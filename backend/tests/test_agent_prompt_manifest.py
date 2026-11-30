"""Optional static prompt receipts are private, deterministic, and never backfilled."""

import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel

from qunxue_api.adapters.research_agent.prompt_manifest import static_prompt_manifest
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.application.disciplinary_agent import DisciplinaryAgentApplication
from qunxue_api.modules.agent_conversation import (
    AgentInterrupted,
    AgentPromptManifest,
    AgentResearchEvent,
    ConversationService,
)

USER_SENTINEL = "synthetic-user-content-not-metadata"
PRIVATE_MEMORY = "synthetic-memory-not-metadata"
KEY = AgentPromptManifest.SNAPSHOT_KEY


def _runner(*, direct_task=False):
    return PydanticAIKnowledgeRunner(
        base_url="http://model.invalid/v1",
        api_key="unused-fixture",
        model="fixture",
        timeout_seconds=5,
        direct_task=direct_task,
    )


def _tools():
    return SimpleNamespace(
        release=SimpleNamespace(knowledge_release_id="receipt-fixture"),
        evidence={},
    )


def test_same_authored_recipe_is_stable_and_declared_changes_are_detected(monkeypatch):
    standard = _runner()
    authored = standard.initial_prompt_manifest()
    assert authored == _runner().initial_prompt_manifest()
    assert authored == AgentPromptManifest(
        "b7b03e8b0adfd24837f67ee7571b9af7c37b050ad34b5f97cae7451361483ecb"
    )
    assert _runner(direct_task=True).initial_prompt_manifest() != authored
    assert static_prompt_manifest([]) is None
    assert static_prompt_manifest(list(reversed(standard._prompt_recipes))) != authored

    role, agent, literal, slots, output = standard._prompt_recipes[0]
    assert (
        static_prompt_manifest(
            [(role, agent, literal + "。", slots, output), *standard._prompt_recipes[1:]]
        )
        != authored
    )
    assert (
        static_prompt_manifest(
            [(role, agent, literal, tuple(reversed(slots)), output), *standard._prompt_recipes[1:]]
        )
        != authored
    )

    (toolset,) = standard._agent.toolsets
    saved = toolset.tools
    monkeypatch.setattr(toolset, "tools", dict(reversed(list(saved.items()))))
    assert standard.initial_prompt_manifest() != authored
    monkeypatch.setattr(toolset, "tools", saved)
    tool = toolset.tools["search_knowledge"]
    reversed_parameters = dict(reversed(list(tool.function_schema.json_schema.items())))
    monkeypatch.setattr(tool.function_schema, "json_schema", reversed_parameters)
    assert standard.initial_prompt_manifest() == authored
    monkeypatch.setattr(tool, "description", "synthetic static description changed")
    assert standard.initial_prompt_manifest() != authored


def test_dynamic_content_and_effective_tools_do_not_become_recipe_metadata():
    runner = _runner()
    recipe = runner.initial_prompt_manifest()
    observed = []

    def model(messages, info):
        observed.append((info.instructions, tuple(tool.name for tool in info.function_tools)))
        return ModelResponse(parts=[TextPart("synthetic answer")])

    tools = _tools()
    with runner._agent.override(model=FunctionModel(model)):
        runner.run(prompt=USER_SENTINEL, conversation=(), tools=tools)
        tools.memory = SimpleNamespace(context=PRIVATE_MEMORY, can_write=False)
        tools.material_prompt_context = [{"title": "synthetic-attachment-not-metadata"}]
        tools.agent_run_checkpoint = {"partial_answer": "synthetic-partial-not-metadata"}
        runner.run(prompt="another synthetic turn", conversation=(), tools=tools)
    assert recipe == runner.initial_prompt_manifest()
    assert "search_memory" not in observed[0][1] and "search_memory" in observed[1][1]
    assert PRIVATE_MEMORY not in observed[0][0] and PRIVATE_MEMORY in observed[1][0]
    assert "synthetic-attachment-not-metadata" in observed[1][0]
    assert "synthetic-partial-not-metadata" in observed[1][0]

    marker = recipe.embed({})[KEY]
    assert marker == {"schema": AgentPromptManifest.SCHEMA, "sha256": recipe.sha256}
    assert "synthetic" not in json.dumps(marker)


@pytest.mark.parametrize(
    "snapshot",
    [
        {"message": "legacy"},
        {KEY: {"schema": "future", "sha256": "a" * 64}},
        {KEY: {"schema": AgentPromptManifest.SCHEMA, "sha256": "A" * 64}},
        {KEY: {"schema": AgentPromptManifest.SCHEMA, "sha256": False}},
        {KEY: {"schema": AgentPromptManifest.SCHEMA, "sha256": "a" * 64, "raw": "private"}},
    ],
)
def test_historical_and_unrecognized_metadata_is_unknown(snapshot):
    assert AgentPromptManifest.read(snapshot) is None


class _BillingWitness:
    def __init__(self):
        self.payloads = []

    def open(self, *, payload, **kwargs):
        self.payloads.append(dict(payload))
        return _BillingScope()


class _BillingScope:
    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def finish(self, outcome):
        assert outcome == "success"


def _user(client):
    response = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": str(uuid4())},
        json={"email": "prompt-manifest@example.invalid", "password": "only-synthetic-37"},
    )
    assert response.status_code == 201
    return UUID(response.json()["user"]["user_id"])


def _app(session, runner, *, origin=None, billing=None):
    return DisciplinaryAgentApplication(
        conversations=ConversationService(SqliteConversationRepository(session)),
        runner=runner,
        tools_factory=_tools,
        initial_prompt_manifest=origin,
        billing=billing,
    )


def test_first_run_binds_before_model_separately_from_billing_and_same_key_replay(plain_client):
    client = plain_client
    user = _user(client)
    db = client.app.state.database
    runner = _runner()
    billing = _BillingWitness()
    calls = []

    def fake_model(messages, info):
        assert "社会学学科 Agent" in info.instructions
        with db.session() as other:
            existing = SqliteConversationRepository(other).find_run(
                user_id=user, idempotency_key="manifest-first"
            )
            assert AgentPromptManifest.read(existing.request_snapshot) == captured
        calls.append("answer")
        return ModelResponse(parts=[TextPart("fixture result")])

    # Leave genuine answer assembly intact; no planner provider or network.
    runner.prepare_research = lambda **_: "conversation"
    captured = runner.initial_prompt_manifest()
    with db.session() as session, runner._agent.override(model=FunctionModel(fake_model)):
        app = _app(session, runner, origin=runner.initial_prompt_manifest, billing=billing)
        result = app.run_turn(
            user_id=user,
            conversation_id=None,
            prompt=USER_SENTINEL,
            idempotency_key="manifest-first",
        )
        repeated = app.run_turn(
            user_id=user, conversation_id=None, prompt="different", idempotency_key="manifest-first"
        )
        stored = app.find_run(user_id=user, idempotency_key="manifest-first").request_snapshot
    assert result.run_id == repeated.run_id
    assert repeated.replayed and calls == ["answer"]
    assert KEY in stored and KEY not in billing.payloads[0]
    assert {key: value for key, value in stored.items() if key != KEY} == billing.payloads[0]


def test_pending_plan_checkpoint_keeps_origin_and_api_omits_it(plain_client):
    user = _user(plain_client)
    db = plain_client.app.state.database
    runner = _runner()

    def planning(*, on_event, **kwargs):
        on_event(AgentResearchEvent(kind="plan", payload={"title": "测试", "steps": ["步骤"]}))
        return "research"

    runner.prepare_research = planning
    with db.session() as session:
        result = _app(session, runner, origin=runner.initial_prompt_manifest).run_turn(
            user_id=user,
            conversation_id=None,
            prompt=USER_SENTINEL,
            idempotency_key="pending-plan",
            mode="deep_research",
        )
        stored = SqliteConversationRepository(session).find_run_by_id(
            user_id=user, run_id=result.run_id
        )
    assert stored.status == "awaiting_plan_confirmation"
    assert stored.request_snapshot["_research_intent"] == "research"
    assert AgentPromptManifest.read(stored.request_snapshot) == runner.initial_prompt_manifest()
    path = f"/api/agent/conversations/{stored.conversation_id}"
    current = plain_client.get(path)
    assert current.status_code == 200, current.text
    assert current.json()["unfinished_runs"][0]["request"]["message"] == USER_SENTINEL
    assert KEY not in current.text and runner.initial_prompt_manifest().sha256 not in current.text

    old_source = os.environ.get("R47_OLD_SOURCE")
    if old_source:
        # Keep the synthetic migrated database and existing synthetic login. The
        # separate process imports untouched old app, schema, and API serialization.
        script = """
import json, sys
from fastapi.testclient import TestClient
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings
url, path, cookies = sys.argv[1:]
settings = Settings(_env_file=None, database_url=url, runtime_mode="mock",
                    model_base_url=None, model_api_key=None, model_name=None)
app = create_app(settings=settings, database=Database(url), require_email_verification=False)
with TestClient(app) as client:
    client.cookies.update(json.loads(cookies))
    response = client.get(path)
    assert response.status_code == 200, response.text
    print(response.text)
"""
        source = str(Path(old_source).resolve())
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                script,
                str(db.engine.url),
                path,
                json.dumps(dict(plain_client.cookies.items())),
            ],
            env={**os.environ, "PYTHONPATH": f"{os.environ['R47_SOCKET_GUARD']}:{source}"},
            capture_output=True,
            text=True,
            timeout=45,
            check=True,
        )
        assert result.stdout.rstrip("\n") == current.text


@pytest.mark.parametrize("tracked", [True, False])
def test_resume_preserves_original_or_unknown_without_consulting_new_recipe(plain_client, tracked):
    user = _user(plain_client)
    db = plain_client.app.state.database
    first = _runner()
    first.prepare_research = lambda **_: "conversation"
    second = _runner(direct_task=True)
    abandoned = "interrupted-seam"

    def interrupted(messages, info):
        raise AgentInterrupted("synthetic cancellation")

    with db.session() as session, first._agent.override(model=FunctionModel(interrupted)):
        app = _app(session, first, origin=first.initial_prompt_manifest if tracked else None)
        with pytest.raises(AgentInterrupted):
            app.run_turn(
                user_id=user,
                conversation_id=None,
                prompt=USER_SENTINEL,
                idempotency_key=abandoned,
            )
        recorded = app.find_run(user_id=user, idempotency_key=abandoned)
    wanted = first.initial_prompt_manifest() if tracked else None
    assert AgentPromptManifest.read(recorded.request_snapshot) == wanted

    def factory_was_not_called():
        pytest.fail("A resumed run may not be newly stamped")

    with (
        db.session() as session,
        second._task_agent.override(
            model=FunctionModel(lambda *_: ModelResponse(parts=[TextPart("synthetic resume")]))
        ),
    ):
        app = _app(session, second, origin=factory_was_not_called)
        resumed = app.run_turn(
            user_id=user,
            conversation_id=None,
            prompt="changed caller prompt",
            idempotency_key=abandoned,
        )
        actual = app.find_run(user_id=user, idempotency_key=abandoned)
    assert resumed.run_id == recorded.run_id
    assert AgentPromptManifest.read(actual.request_snapshot) == wanted
    assert actual.request_snapshot["message"] == USER_SENTINEL
