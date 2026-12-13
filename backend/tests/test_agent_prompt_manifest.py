"""Optional static prompt receipts are private, deterministic, and never backfilled."""

import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
import test_agent_billing as billing
from agent_prompt_recipe_history import ADDED, before_context
from fastapi.testclient import TestClient
from openai import AsyncOpenAI
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel

from qunxue_api.adapters.model import ModelEndpoint, ModelRouteExecutor
from qunxue_api.adapters.research_agent import pydantic_runner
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
PRE_DEEP_CASE_RECIPE = AgentPromptManifest(
    "b7b03e8b0adfd24837f67ee7571b9af7c37b050ad34b5f97cae7451361483ecb"
)
make_agent = billing.make_agent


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
        "eac1d0676de420a6c347dd977ca7b61937cd2d228f8be754964b19760fe94b70"
    )
    assert _runner(direct_task=True).initial_prompt_manifest() != authored
    assert static_prompt_manifest([]) is None
    assert static_prompt_manifest(list(reversed(standard._prompt_recipes))) != authored

    role, agent, literal, slots, output = standard._prompt_recipes[0]
    deep_labels = (
        "deep_research.investigation.user_suffix",
        "deep_research.review.user_prefix",
        "deep_research.continuation.user",
    )
    map_labels = ("research_map.user_prefix", "research_map.user_suffix")
    assert tuple(label for label, _ in slots if label in deep_labels) == deep_labels
    assert tuple(label for label, _ in slots if label in map_labels) == map_labels
    direct_slots = _runner(direct_task=True)._prompt_recipes[0][3]
    assert not any(label in map_labels for label, _ in direct_slots)

    original = before_context(standard)
    assert static_prompt_manifest(original) == AgentPromptManifest(
        "0672b2f45f7df69b59a5dde33fd03b10a620470b27cffe2e534f21fb1ceb029e"
    )
    for index, (stage, sdk, text, stage_slots, schema) in enumerate(standard._prompt_recipes):
        for offset, (label, fragment) in enumerate(stage_slots):
            if label not in ADDED[stage]:
                continue
            assert fragment is not None
            edited = list(stage_slots)
            edited[offset] = (label, fragment + "。")
            changed_recipes = standard._prompt_recipes.copy()
            changed_recipes[index] = (stage, sdk, text, tuple(edited), schema)
            assert static_prompt_manifest(changed_recipes) != authored

    def projected(exclude):
        retained = tuple(item for item in original[0][3] if item[0] not in exclude)
        return static_prompt_manifest(
            [(role, agent, literal, retained, output), *original[1:]]
        )

    assert projected(map_labels) == AgentPromptManifest(
        "ee567f1bbc2e8fad0d1211583bba8fa3acbfa554af3738ecdfbaeee945fb5b73"
    )
    assert projected((*map_labels, *deep_labels)) == PRE_DEEP_CASE_RECIPE
    for offset, (label, _) in enumerate(slots):
        if label not in (*deep_labels, *map_labels):
            continue
        label, fragment = slots[offset]
        assert fragment is not None
        changed = (*slots[:offset], (label, fragment + "。"), *slots[offset + 1:])
        assert static_prompt_manifest(
            [(role, agent, literal, changed, output), *standard._prompt_recipes[1:]]
        ) != authored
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


def test_authored_map_policy_matches_private_receipt_before_sdk_dispatch(plain_client, monkeypatch):
    """Only the authored template affects the static receipt; the map is per-turn data."""
    user = _user(plain_client)
    db = plain_client.app.state.database
    phrase = "不要让用户填空表"
    changed_phrase = "不要要求用户填写表格"
    original = pydantic_runner._RESEARCH_MAP_USER_PREFIX
    assert original.count(phrase) == 1
    edited = original.replace(phrase, changed_phrase)
    map_a = "synthetic-map-context-A"
    map_b = "synthetic-map-context-B"

    def deny_network(*_):
        pytest.fail("Unexpected HTTP outside the synthetic model fixture")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", deny_network)

    def lane(key, prefix, map_id, *, use_map=True, deep=False, classroom=False):
        requests = []

        def respond(request):
            assert request.url.host == "recipe-map.invalid"
            assert request.url.path == "/v1/chat/completions"
            payload = json.loads(request.content)
            requests.append((bytes(request.content), payload))
            with db.session() as independent:
                run = SqliteConversationRepository(independent).find_run(
                    user_id=user, idempotency_key=key,
                )
                assert run.status == "running"
                receipt = run.request_snapshot[KEY]
                assert receipt == {"schema": AgentPromptManifest.SCHEMA, "sha256": manifest.sha256}
                encoded_receipt = json.dumps(receipt)
                assert USER_SENTINEL not in encoded_receipt and map_id not in encoded_receipt
            reply = {"id": "fixture-answer", "created": 1, "model": "fixture"}
            usage = {"prompt_tokens": 80, "completion_tokens": 20, "total_tokens": 100}
            if payload.get("stream"):
                finish = "length" if deep and len(requests) == 2 else "stop"
                chunks = (
                    {"choices": [{
                        "index": 0, "delta": {"role": "assistant", "content": "答。"},
                        "finish_reason": None,
                    }]},
                    {"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                    {"choices": [], "usage": usage},
                )
                frames = [
                    "data: " + json.dumps({**reply, "object": "chat.completion.chunk", **item})
                    for item in chunks
                ]
                return httpx.Response(
                    200,
                    headers={"content-type": "text/event-stream"},
                    content="\n\n".join([*frames, "data: [DONE]", ""]),
                )
            return httpx.Response(200, json={
                **reply, "object": "chat.completion", "usage": usage,
                "choices": [{
                    "index": 0, "finish_reason": "stop",
                    "message": {"role": "assistant", "content": "合成备忘。"},
                }],
            })

        def client(**kwargs):
            return AsyncOpenAI(
                **kwargs, http_client=httpx.AsyncClient(
                    transport=httpx.MockTransport(respond), trust_env=False,
                ),
            )

        def tools():
            return SimpleNamespace(
                release=SimpleNamespace(knowledge_release_id="recipe-fixture"),
                evidence={}, research_map_enabled=use_map, enable_research_map=lambda _: None,
                research_map={"schema_version": 1, "nodes": [{"id": map_id}], "relations": []},
                deep_research_enabled=deep,
            )

        with monkeypatch.context() as scoped:
            scoped.setattr(pydantic_runner, "AsyncOpenAI", client)
            scoped.setattr(pydantic_runner, "_RESEARCH_MAP_USER_PREFIX", prefix)
            endpoint = ModelEndpoint(
                endpoint_id="primary", base_url="https://recipe-map.invalid/v1",
                model="fixture", api_key="fixture", timeout_seconds=4, provider="openai-compatible",
            )
            runner = PydanticAIKnowledgeRunner(
                base_url=endpoint.base_url, api_key=endpoint.api_key, model=endpoint.model,
                timeout_seconds=4, route_executor=ModelRouteExecutor(endpoints=(endpoint,)),
                direct_task=classroom,
            )
            runner.prepare_research = lambda **_: "conversation"
            manifest = runner.initial_prompt_manifest()
            assert manifest is not None
            with db.session() as session:
                app = DisciplinaryAgentApplication(
                    conversations=ConversationService(SqliteConversationRepository(session)),
                    runner=runner, tools_factory=tools,
                    initial_prompt_manifest=runner.initial_prompt_manifest,
                    teaching=classroom,
                )
                deltas = []
                kwargs = {
                    "user_id": user, "conversation_id": None, "prompt": USER_SENTINEL,
                    "idempotency_key": key, "workspace": "research" if use_map else "agent",
                    "on_delta": None if classroom else deltas.append,
                }
                result = app.run_turn(**kwargs)
                stored = app.find_run(user_id=user, idempotency_key=key)
                assert stored.status == "completed"
                assert AgentPromptManifest.read(stored.request_snapshot) == manifest
                if not classroom:
                    assert "".join(deltas) == result.result.answer
                    assert "合成备忘。" not in result.result.answer
                count = len(requests)
                replay = app.run_turn(**kwargs)
                assert replay.replayed and replay.run_id == result.run_id
                assert len(requests) == count == (3 if deep else 1)
                assert app.find_run(user_id=user, idempotency_key=key).request_snapshot == (
                    stored.request_snapshot
                )
        return manifest, requests

    first, first_calls = lane("map-original", original, map_a)
    changed, changed_calls = lane("map-edited", edited, map_a)
    dynamic, dynamic_calls = lane("map-data", original, map_b)
    base_body = first_calls[0][0]
    assert base_body.count(phrase.encode()) == 1 and base_body.count(map_a.encode()) == 1
    assert base_body.replace(phrase.encode(), changed_phrase.encode()) == changed_calls[0][0]
    assert base_body.replace(map_a.encode(), map_b.encode()) == dynamic_calls[0][0]
    assert first == dynamic and changed != first

    absent, absent_calls = lane("map-absent", original, map_a, use_map=False)
    absent_edit, absent_edit_calls = lane("map-absent-edited", edited, map_a, use_map=False)
    assert absent_calls == absent_edit_calls
    assert b"<research_map_policy>" not in absent_calls[0][0]
    # This is the runner's static authored recipe, not an effective per-turn hash.
    assert absent == first and absent_edit == changed

    classroom, classroom_calls = lane("class-map", original, map_a, classroom=True)
    classroom_edit, classroom_edit_calls = lane("class-map-edited", edited, map_a, classroom=True)
    assert classroom == classroom_edit and classroom_calls == classroom_edit_calls
    assert b"<research_map_policy>" not in classroom_calls[0][0]

    confirmed, deep_calls = lane("map-deep-fixture", original, map_a, deep=True)
    assert confirmed == first
    first_stage, review, next_stage = [payload for _, payload in deep_calls]
    assert not first_stage.get("stream") and review["stream"] and next_stage["stream"]
    prompts = [payload["messages"][-1]["content"] for _, payload in deep_calls]
    assert prompts[0].endswith(pydantic_runner._DEEP_INVESTIGATION_SUFFIX)
    assert prompts[1].startswith(pydantic_runner._DEEP_REVIEW_PREFIX)
    assert all(phrase in message and map_a in message for message in prompts[:2])
    assert prompts[2] == pydantic_runner._DEEP_CONTINUATION_PROMPT
    assert any(
        "<research_map_policy>" in (message.get("content") or "")
        for message in next_stage["messages"][:-1]
    )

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
        # This is the actual pre-extension digest, not a receipt recalculated on resume.
        old_origin = (lambda: PRE_DEEP_CASE_RECIPE) if tracked else None
        app = _app(session, first, origin=old_origin)
        with pytest.raises(AgentInterrupted):
            app.run_turn(
                user_id=user,
                conversation_id=None,
                prompt=USER_SENTINEL,
                idempotency_key=abandoned,
            )
        recorded = app.find_run(user_id=user, idempotency_key=abandoned)
    wanted = PRE_DEEP_CASE_RECIPE if tracked else None
    assert first.initial_prompt_manifest() != wanted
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


@pytest.mark.parametrize("runtime_mode", ["base", "sft"])
def test_confirmed_deep_review_binds_authored_text_before_any_provider_call(
    make_agent, monkeypatch, runtime_mode,
):
    """Real HTTP/SSE and SQLite; replace only the OpenAI SDK's transport."""
    app = make_agent(
        runtime_mode=runtime_mode,
        model_sft_resource_id="synthetic-fixture" if runtime_mode == "sft" else None,
        billing_max_operation_usd_micro=4_000_000,
        billing_max_attempt_usd_micro=300_000,
        billing_daily_budget_usd_micro=10_000_000,
        billing_agent_daily_budget_usd_micro=10_000_000,
        billing_agent_user_daily_budget_usd_micro=10_000_000,
    )
    authored = "检查是否覆盖问题、有无只读摘要"
    changed = "逐项核对是否覆盖问题、有无只读摘要"
    original_prefix = pydantic_runner._DEEP_REVIEW_PREFIX
    stages = ("plan", "investigation", "review")
    records = []

    def read_run():
        with app.state.database.session() as db:
            row = SqliteConversationRepository(db).find_run(
                user_id=UUID(user), idempotency_key=key,
            )
        assert row is not None
        return row

    def reject_network(*_args):
        pytest.fail("Unexpected HTTP outside the local model fixture")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", reject_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)

    def provider(request):
        assert request.url.host == "r12.invalid"
        assert request.url.path == "/v1/chat/completions"
        expected_adapter = "synthetic-fixture" if runtime_mode == "sft" else None
        assert request.headers.get("X-LoRA-ID") == expected_adapter
        raw = request.content
        payload = json.loads(raw)
        stage = stages[len(records)]
        row = read_run()
        manifest = AgentPromptManifest.read(row.request_snapshot)
        assert row.status == "running" and manifest is not None
        assert row.request_snapshot[KEY] == {
            "schema": AgentPromptManifest.SCHEMA, "sha256": manifest.sha256,
        }
        records.append((row.run_id, manifest, raw))
        reply = {"id": str(uuid4()), "created": 1, "model": payload["model"]}
        usage = {
            "prompt_tokens": 80, "completion_tokens": 20, "total_tokens": 100,
            "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
        }
        if stage == "plan":
            args = {"request_type": "research", "title": "合成案例", "steps": ["核对记录"]}
            call = {
                "id": "synthetic-plan", "type": "function",
                "function": {
                    "name": payload["tools"][0]["function"]["name"],
                    "arguments": json.dumps(args, ensure_ascii=False),
                },
            }
            message = {"role": "assistant", "tool_calls": [call]}
            finish = "tool_calls"
        elif stage == "investigation":
            last_user_message = payload["messages"][-1]["content"]
            assert question in last_user_message
            assert last_user_message.endswith(pydantic_runner._DEEP_INVESTIGATION_SUFFIX)
            message = {"role": "assistant", "content": "Synthetic evidence."}
            finish = "stop"
        else:
            assert payload["stream"]
            assert payload["messages"][-1]["content"].startswith(
                pydantic_runner._DEEP_REVIEW_PREFIX
            )
            chunks = [
                {"choices": [{"index": 0, "delta": {"role": "assistant", "content": "Report."}}]},
                {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
                {"choices": [], "usage": usage},
            ]
            frames = [
                "data: " + json.dumps({**reply, "object": "chat.completion.chunk", **chunk})
                for chunk in chunks
            ]
            return httpx.Response(
                200, headers={"content-type": "text/event-stream"},
                content="\n\n".join([*frames, "data: [DONE]"]) + "\n\n",
            )
        return httpx.Response(200, json={
            **reply, "object": "chat.completion", "usage": usage,
            "choices": [{"index": 0, "finish_reason": finish, "message": message}],
        })

    def model_client(**kwargs):
        return AsyncOpenAI(
            **kwargs, http_client=httpx.AsyncClient(
                transport=httpx.MockTransport(provider), trust_env=False,
            ),
        )

    monkeypatch.setattr(pydantic_runner, "AsyncOpenAI", model_client)
    original_question = "研究合成案例：校内公共空间分配"
    other_question = "研究合成案例：社区公共空间分配"
    cases = []
    with TestClient(app) as client:
        user = billing.register(client, "deep-manifest-fixture@example.invalid")
        billing.set_balance(client, user, 100_000)
        for question, prefix in (
            (original_question, original_prefix),
            (original_question, original_prefix.replace(authored, changed)),
            (other_question, original_prefix.replace(authored, changed)),
        ):
            monkeypatch.setattr(pydantic_runner, "_DEEP_REVIEW_PREFIX", prefix)
            key = str(uuid4())
            records.clear()
            initial = {"message": question, "mode": "deep_research"}
            waiting = billing.turn(client, key, **initial)
            assert "event: research_waiting" in waiting, waiting
            assert len(records) == 1
            proposed = read_run()
            assert proposed.status == "awaiting_plan_confirmation"
            started = billing.event_data(waiting, "turn_started")
            assert started["run_id"] == str(proposed.run_id)
            assert started["runtime_mode"] == runtime_mode
            confirmation = {
                **initial, "conversation_id": str(proposed.conversation_id),
                "deep_research_run_id": started["run_id"], "deep_research_action": "confirm",
            }
            finalized = billing.turn(client, key, **confirmation)
            assert "event: turn_completed" in finalized and "Report." in finalized, finalized
            assert len(records) == 3
            complete = read_run()
            assert complete.status == "completed"
            digest = records[0][1]
            assert all(record[:2] == (proposed.run_id, digest) for record in records)
            assert AgentPromptManifest.read(proposed.request_snapshot) == digest
            assert AgentPromptManifest.read(complete.request_snapshot) == digest
            replay = billing.turn(client, key, **confirmation)
            assert "event: turn_completed" in replay and len(records) == 3
            assert read_run().request_snapshot == complete.request_snapshot
            fetched = client.get(f"/api/agent/conversations/{complete.conversation_id}")
            assert fetched.status_code == 200
            assert all(secret not in waiting + finalized + replay + fetched.text
                       for secret in (KEY, digest.sha256))
            cases.append((digest, [record[2] for record in records]))

    (first, first_wire), (edited, edited_wire), (dynamic, dynamic_wire) = cases
    assert first != edited == dynamic
    assert first_wire[:2] == edited_wire[:2]
    assert first_wire[2].replace(authored.encode(), changed.encode(), 1) == edited_wire[2]
    assert all(old != new for old, new in zip(edited_wire, dynamic_wire, strict=True))
