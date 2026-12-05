"""Trace request-local theory resources through the mounted application."""

from dataclasses import dataclass
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, text
from test_agent_billing import make_agent as make_agent
from test_agent_theory_plan_receipt_application import (
    apply,
    state,
)
from test_agent_theory_plan_receipt_application import (
    chat as chat,
)
from test_agent_theory_plan_receipt_application import (
    prepared as prepared,
)
from test_theory_matching_api import (
    _create_confirmed_task,
    _install_pre_reviewed_release,
    _start_payload,
)

from qunxue_api import bootstrap
from qunxue_api.application import TheoryMatchingApplication


@dataclass(frozen=True)
class Assembly:
    application: TheoryMatchingApplication

    def assert_policy(self, *, rollback: bool, billing: bool, commit: bool):
        application = self.application
        session = application._matching_requests._session
        assert application._research_tasks._session is session
        assert application._matching._repository._session is session
        assert (application._rollback is not None) is rollback
        assert (application._billing is not None) is billing
        assert (application._commit is not None) is commit
        if rollback:
            assert application._rollback.__self__ is session
        if commit:
            assert application._commit.__self__ is session
        # These two checks must operate on the same request-local authorization context.
        auth = application._matching._allows_model_phenomenon
        saved = application._matching._saved_model_evidence
        assert auth is not None
        assert saved is not None
        assert auth.__self__ is saved.__self__
        assert auth.__self__._has_owned_materials.__self__._session is session


@pytest.fixture
def assemblies(monkeypatch) -> list[Assembly]:
    calls: list[Assembly] = []

    def observe(**kwargs):
        application = TheoryMatchingApplication(**kwargs)
        calls.append(Assembly(application))
        return application

    monkeypatch.setattr(bootstrap, "TheoryMatchingApplication", observe)
    return calls


def _rows(client, table):
    with client.app.state.database.engine.connect() as conn:
        return int(conn.scalar(text(f"SELECT count(*) FROM {table}")))


def test_mounted_matching_and_replay_share_required_authority(client, assemblies):
    navigation, confirmed = _create_confirmed_task(client)
    release = _install_pre_reviewed_release(client)
    payload = _start_payload(navigation, confirmed, knowledge_release_id=release)
    url = f"/api/research-tasks/{navigation['task_id']}/match-runs"
    headers = {"Idempotency-Key": str(uuid4())}
    credit_rows = _rows(client, "credit_ledger")

    start = client.post(url, headers=headers, json=payload)
    assert start.status_code == 200, start.text
    replay = client.post(url, headers=headers, json=payload)
    assert replay.status_code == 200, replay.text
    assert replay.json() == start.json()
    assert _rows(client, "match_runs") == 1
    assert _rows(client, "credit_ledger") == credit_rows
    assert len(assemblies) == 2
    for row in assemblies:
        row.assert_policy(rollback=True, billing=False, commit=True)
    assert (
        assemblies[0].application._matching_requests._session
        is not assemblies[1].application._matching_requests._session
    )


def test_real_paid_lifespan_keeps_billing_with_the_caller(make_agent, assemblies):
    app = make_agent()
    assert assemblies == []
    with TestClient(app):
        with app.state.theory_matching_application_scope():
            assert len(assemblies) == 1
            assemblies[-1].assert_policy(rollback=True, billing=True, commit=True)

        with app.state.disciplinary_agent_scope():
            assert len(assemblies) == 2
            assemblies[-1].assert_policy(rollback=True, billing=False, commit=False)


def test_mounted_receipt_commits_once_in_outer_immediate_scope(prepared, assemblies):
    client, base, task, shown, receipt = prepared
    assemblies.clear()
    original = state(client, task, shown)
    statements: list[str] = []
    engine = client.app.state.database.engine

    def record(_conn, _cursor, statement, *_args):
        if statement.upper().startswith("BEGIN"):
            statements.append(statement.upper())

    event.listen(engine, "before_cursor_execute", record)
    try:
        accepted = apply(client, base, task, receipt)
        assert accepted.status_code == 201, accepted.text
        replay = apply(client, base, task, receipt)
        assert replay.status_code in (200, 201), replay.text
        assert replay.json() == accepted.json()
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert statements.count("BEGIN IMMEDIATE") == 2
    final = state(client, task, shown)
    assert final[3] == original[3] + 1  # Number of formal confirmed plans.
    assert len(assemblies) == 2
    for row in assemblies:
        row.assert_policy(rollback=False, billing=False, commit=False)


@pytest.fixture
def paid_matching_client(unstarted_client, make_agent, assemblies, monkeypatch):
    import json
    from types import SimpleNamespace
    from urllib.parse import urlsplit

    from billing.test_legacy_research_api import MATCHING_RELEASE, static_matching_evidence_factory
    from test_agent_billing import set_balance

    from qunxue_api.adapters.model import ModelGateway, OpenAICompatibleModelProvider

    identity = {"email": "r26-paid-matching@example.invalid", "password": "test-passphrase-123"}
    with unstarted_client as seed:
        registered = seed.post(
            "/api/session/register",
            headers={"Idempotency-Key": str(uuid4())},
            json=identity,
        )
        assert registered.status_code == 201, registered.text
        user_id = registered.json()["user"]["user_id"]
        project, phenomenon = _create_confirmed_task(seed, register=False)
    assemblies.clear()

    # The intentionally pluggable catalog/evidence data is local and synthetic. The
    # matching service, authority, Session, paid route and ledger remain production wiring.
    monkeypatch.setattr(bootstrap, "build_theory_evidence_source", static_matching_evidence_factory)
    release = MATCHING_RELEASE
    posted_model_requests = []

    class LocalResponse:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, _limit):
            model_result = {
                "status": "ok",
                "knowledge_release_id": release.knowledge_release_id,
                "theory_ids": [],
                "output": {
                    "verdict": "conditional",
                    "match_rationale": "Local synthetic evidence",
                    "applicable_conditions": [],
                    "limitations": [],
                    "material_requirements": [],
                    "evidence_gaps": [],
                    "alternative_explanations": [],
                    "evidence_ref_ids": [],
                },
            }
            return json.dumps(
                {
                    "id": f"r26-synthetic-response-{len(posted_model_requests)}",
                    "model": "gpt-6-luna",
                    "choices": [
                        {"message": {"content": json.dumps(model_result)}, "finish_reason": "stop"},
                    ],
                    "usage": {
                        "prompt_tokens": 1000,
                        "completion_tokens": 100,
                        "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                    },
                }
            ).encode()

    def local_transport(request, **_kwargs):
        assert urlsplit(request.full_url).hostname == "r26-proof.invalid"
        posted_model_requests.append(json.loads(request.data))
        return LocalResponse()

    monkeypatch.setattr(
        "qunxue_api.adapters.model.openai_compatible_provider.urlopen", local_transport
    )
    app = make_agent()
    with TestClient(app) as client:
        signed_in = client.post(
            "/api/session/login", headers={"Idempotency-Key": str(uuid4())}, json=identity
        )
        assert signed_in.status_code == 200, signed_in.text
        set_balance(client, user_id, 10_000)
        app.state.knowledge_catalog = SimpleNamespace(current_release=lambda **_: release)
        app.state.model_gateway = ModelGateway(
            provider=OpenAICompatibleModelProvider(
                base_url="https://r26-proof.invalid/v1",
                api_key=None,
                model="gpt-6-luna",
                timeout_seconds=1,
                capability_tier="base",
                require_billing=True,
            ),
            recorder=app.state.model_invocation_recorder,
            contract_version="r26-synthetic",
        )
        yield client, app, project, phenomenon, release, user_id, posted_model_requests


def test_real_paid_rest_match_charges_once_under_mounted_lifespan(paid_matching_client, assemblies):
    client, app, project, phenomenon, release, user_id, posted_model_requests = paid_matching_client
    address = f"/api/research-tasks/{project['task_id']}/match-runs"
    payload = _start_payload(project, phenomenon, knowledge_release_id=release.knowledge_release_id)
    headers = {"Idempotency-Key": str(uuid4())}
    started = client.post(address, headers=headers, json=payload)
    assert started.status_code == 200, started.text
    requests_after_start = len(posted_model_requests)
    assert requests_after_start > 0
    replay = client.post(address, headers=headers, json=payload)
    assert replay.status_code == 200, replay.text
    assert replay.json() == started.json()
    assert len(posted_model_requests) == requests_after_start
    assert len(assemblies) == 2
    for row in assemblies:
        row.assert_policy(rollback=True, billing=True, commit=True)

    with app.state.database.engine.connect() as db:
        ledger = db.execute(
            text("SELECT user_id, status FROM billing_operations WHERE user_id=:user"),
            {"user": user_id},
        ).all()
        balance = db.scalar(
            text("SELECT balance FROM credit_accounts WHERE user_id=:user"), {"user": user_id}
        )
        assert ledger == [(user_id, "success")]
        assert balance is not None and balance < 10_000
        assert db.scalar(text("SELECT count(*) FROM match_runs")) == 1


def test_paid_agent_tool_keeps_the_only_charge_in_the_mounted_turn(
    paid_matching_client, assemblies, monkeypatch
):
    import json

    import httpx
    from openai import AsyncOpenAI

    from qunxue_api.adapters.research_agent import pydantic_runner

    client, app, project, _, _, user_id, posted_model_requests = paid_matching_client
    stream_payloads = []
    answer = "本地付费 Agent 回合已核对理论匹配。"
    tool_name = "start_theory_matching"

    def respond(request):
        assert request.url.host == "r12.invalid"
        assert request.url.path == "/v1/chat/completions"
        payload = json.loads(request.content)
        receipt = {"id": str(uuid4()), "created": 1, "model": payload["model"]}
        usage = {
            "prompt_tokens": 80,
            "completion_tokens": 25,
            "total_tokens": 105,
            "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
        }
        if not payload.get("stream"):
            return httpx.Response(
                200,
                json=dict(
                    receipt,
                    object="chat.completion",
                    usage=usage,
                    choices=[
                        {
                            "index": 0,
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "tool_calls": [
                                    {
                                        "id": "local-decision",
                                        "type": "function",
                                        "function": {
                                            "name": payload["tools"][0]["function"]["name"],
                                            "arguments": json.dumps(
                                                {
                                                    "request_type": "research",
                                                    "title": "人口流动",
                                                    "steps": ["界定问题", "比较理论证据"],
                                                }
                                            ),
                                        },
                                    }
                                ],
                            },
                        },
                    ],
                ),
            )

        stream_payloads.append(payload)
        first = len(stream_payloads) == 1
        if first:
            assert tool_name in [t["function"]["name"] for t in payload["tools"]]
            delta = {
                "role": "assistant",
                "tool_calls": [
                    {
                        "index": 0,
                        "id": "local-matching",
                        "type": "function",
                        "function": {"name": tool_name, "arguments": "{}"},
                    }
                ],
            }
        else:
            delta = {"role": "assistant", "content": answer}
        parts = [
            {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
            {
                "choices": [
                    {
                        "index": 0,
                        "delta": {},
                        "finish_reason": "tool_calls" if first else "stop",
                    }
                ]
            },
            {"choices": [], "usage": usage},
        ]
        sse = "".join(
            "data: " + json.dumps(dict(receipt, object="chat.completion.chunk", **part)) + "\n\n"
            for part in parts
        )
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=sse + "data: [DONE]\n\n"
        )

    def local_client(**kwargs):
        return AsyncOpenAI(
            **kwargs, http_client=httpx.AsyncClient(transport=httpx.MockTransport(respond))
        )

    monkeypatch.setattr(pydantic_runner, "AsyncOpenAI", local_client)
    headers = {"Idempotency-Key": str(uuid4())}
    payload = {
        "task_id": project["task_id"],
        "workspace": "research",
        "message": "研究人口流动，请开始理论匹配。",
        "web_search": False,
    }
    result = client.post("/api/agent/turns", headers=headers, json=payload)
    assert result.status_code == 200, result.text
    assert "event: turn_completed" in result.text, result.text
    assert len(stream_payloads) == 2
    assert posted_model_requests, result.text
    calls = len(posted_model_requests)
    replay = client.post("/api/agent/turns", headers=headers, json=payload)
    assert replay.status_code == 200, replay.text
    assert "event: turn_completed" in replay.text
    assert len(posted_model_requests) == calls
    assert len(stream_payloads) == 2
    for row in assemblies:
        row.assert_policy(rollback=True, billing=False, commit=False)
    with app.state.database.engine.connect() as db:
        ledger = db.execute(
            text("SELECT user_id, status FROM billing_operations WHERE user_id=:user"),
            {"user": user_id},
        ).all()
        assert ledger == [(user_id, "success")]
        assert db.scalar(text("SELECT count(*) FROM match_runs")) == 1
