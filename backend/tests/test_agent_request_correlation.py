import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.openai import OpenAIChatModel
from sqlalchemy import text
from test_agent_billing import event_data, product_settings, register
from test_agent_billing import model_requests as model_requests
from test_agent_conversation import _agent_endpoints

from qunxue_api.adapters.model.routing import (
    InMemoryModelAttemptRecorder,
    ModelEndpoint,
    ModelRouteExecutor,
)
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.adapters.research_agent.sdk_provider import AgentChatModel
from qunxue_api.api.request_id import REQUEST_ID_HEADER
from qunxue_api.api.routes.agent import _agent_request_id
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.agent_conversation import agent_request_scope, current_agent_request_id


def test_sse_request_id_joins_primary_fallback_and_replay_without_new_attempts(
    unstarted_client, model_requests, monkeypatch
):
    provider_calls = model_requests()
    respond = httpx.MockTransport.handle_async_request
    first_planner, second_planner = Event(), Event()

    async def interleave(self, request):
        if request.url.path == "/v1/chat/completions":
            payload = json.loads(request.content)
            first_lane = "测试用户甲" in json.dumps(payload["messages"], ensure_ascii=False)
            if not payload["stream"]:
                if first_lane:
                    first_planner.set()
                    assert await asyncio.to_thread(second_planner.wait, 12)
                else:
                    second_planner.set()
            elif first_lane and request.url.host == "r12.invalid":
                # Use the real OpenAI SDK's 429 classification and route fallback.
                return httpx.Response(429, json={"error": {"message": "synthetic rate limit"}})
        return await respond(self, request)

    monkeypatch.setattr(httpx.MockTransport, "handle_async_request", interleave)
    database = unstarted_client.app.state.database
    app = create_app(
        settings=product_settings(
            unstarted_client,
            model_fallbacks=[
                {
                    "base_url": "https://api.deepseek.com/v1",
                    "model": "deepseek-flash",
                    "api_key": "synthetic",
                },
            ],
        ),
        database=database,
        require_email_verification=False,
    )
    forged_id = str(uuid4())
    turns = (
        (str(uuid4()), "你好，测试用户甲"),
        (str(uuid4()), "你好，测试用户乙"),
    )

    def post(client, index):
        key, prompt = turns[index]
        response = client.post(
            "/api/agent/turns",
            headers={"Idempotency-Key": key, REQUEST_ID_HEADER: forged_id},
            json={"message": prompt},
        )
        assert response.status_code == 200, response.text
        assert "event: turn_completed" in response.text, response.text
        request_id = UUID(response.headers[REQUEST_ID_HEADER])
        assert request_id.version == 4 and str(request_id) != forged_id
        started = event_data(response.text, "turn_started")
        return request_id, UUID(started["run_id"]), started["replayed"]

    def ledger_snapshot():
        with database.engine.connect() as conn:
            return tuple(
                tuple(conn.execute(text(query)))
                for query in (
                    "SELECT attempt_id, route_id, run_id, outcome FROM billing_attempts "
                    "ORDER BY attempt_id",
                    "SELECT entry_id, user_id, points FROM credit_ledger ORDER BY entry_id",
                    "SELECT user_id, balance FROM credit_accounts ORDER BY user_id",
                    "SELECT attempt_id, request_id, trace_id FROM model_route_attempts "
                    "ORDER BY attempt_id",
                )
            )

    with TestClient(app) as first_client:
        second_client = TestClient(app)
        try:
            register(first_client, "correlation-first@example.invalid")
            register(second_client, "correlation-second@example.invalid")
            with ThreadPoolExecutor(max_workers=2) as pool:
                first = pool.submit(post, first_client, 0)
                assert first_planner.wait(12), "first Agent request never reached the mock planner"
                second = pool.submit(post, second_client, 1)
                original = (first.result(), second.result())
        finally:
            second_client.close()

        assert original[0][0] != original[1][0]
        assert original[0][1] != original[1][1]
        assert all(replayed is False for _, _, replayed in original)
        attempts = app.state.model_attempt_recorder
        first_attempts = attempts.list_for_agent_run(original[0][1])
        second_attempts = attempts.list_for_agent_run(original[1][1])
        assert (len(first_attempts), len(second_attempts)) == (3, 2)
        for (request_id, run_id, _), rows in zip(
            original, (first_attempts, second_attempts), strict=True
        ):
            assert {row.request_id for row in rows} == {request_id}
            assert {row.agent_run_id for row in rows} == {run_id}

        primary, = (row for row in first_attempts if not row.success)
        fallback, = (row for row in first_attempts if row.fallback)
        assert primary.failure_code == "model_rate_limited"
        assert fallback.success and fallback.route_id == primary.route_id
        assert fallback.trace_id == primary.trace_id
        all_attempts = first_attempts + second_attempts
        assert len({row.attempt_id for row in all_attempts}) == 5
        assert len({row.route_id for row in all_attempts}) == 4
        assert len({row.trace_id for row in all_attempts}) == 4
        assert all(row.trace_id != row.request_id for row in all_attempts)

        before = ledger_snapshot()
        assert len(before[0]) == 5
        assert len({row.route_id for row in before[0]}) == 4
        assert len(provider_calls) == 4  # Four successful completions plus the rejected 429.
        replay_id, replay_run, replayed = post(first_client, 0)
        assert replayed is True and replay_run == original[0][1]
        assert replay_id not in {request_id for request_id, _, _ in original}
        assert ledger_snapshot() == before
        assert len(provider_calls) == 4


def test_non_http_agent_attempts_keep_a_fresh_request_and_trace_per_route(
    model_requests, monkeypatch
):
    model_requests()  # Deny outbound I/O even if the patched completion method is bypassed.

    async def respond(self, *_args, **_kwargs):
        if self.base_url.startswith("https://primary."):
            raise ModelHTTPError(status_code=429, model_name=self.model_name)
        return object()

    monkeypatch.setattr(OpenAIChatModel, "_completions_create", respond)
    recorder = InMemoryModelAttemptRecorder()
    executor = ModelRouteExecutor(endpoints=_agent_endpoints(), recorder=recorder)
    runner = PydanticAIKnowledgeRunner(
        base_url="https://primary.example.test/v1",
        api_key="synthetic",
        model="primary-model",
        timeout_seconds=30,
        fallback_endpoints=(("https://backup.example.test/v1", "synthetic", "backup-model"),),
        route_executor=executor,
    )
    model = runner._agent.model
    assert isinstance(model, AgentChatModel)
    for _ in range(2):
        asyncio.run(model._completions_create([], False, {}, ModelRequestParameters()))

    a, b, c, d = recorder.list_all()
    assert len({row.attempt_id for row in (a, b, c, d)}) == 4
    assert all(row.agent_run_id is None for row in (a, b, c, d))
    assert a.context.request_id == b.context.request_id
    assert c.context.request_id == d.context.request_id != a.context.request_id
    assert a.context.trace_id == b.context.trace_id != c.context.trace_id == d.context.trace_id
    assert a.route_id == b.route_id != c.route_id == d.route_id
    assert a.context.request_id != a.context.trace_id
    assert c.context.request_id != c.context.trace_id


@pytest.mark.parametrize("state_id", [None, "invalid", str(UUID(int=1)), uuid4().hex])
def test_unvalidated_state_and_inbound_header_cannot_supply_agent_request_id(state_id):
    request = Request(
        {
            "type": "http",
            "state": {"request_id": state_id},
            "headers": [(b"x-request-id", str(uuid4()).encode())],
        }
    )
    assert _agent_request_id(request) is None


def test_agent_request_scope_restores_outer_value_when_worker_fails():
    outer, inner = uuid4(), uuid4()
    assert current_agent_request_id() is None
    with agent_request_scope(outer):
        assert current_agent_request_id() == outer
        with (
            pytest.raises(RuntimeError, match="synthetic worker failure"),
            agent_request_scope(inner),
        ):
            assert current_agent_request_id() == inner
            raise RuntimeError("synthetic worker failure")
        assert current_agent_request_id() == outer
    assert current_agent_request_id() is None


def test_public_runner_routes_stream_once_and_keeps_planner_and_turn_usage_separate(
    model_requests, monkeypatch
):
    """Use the locked SDK and actual serialized requests, without a network connection."""
    accepted = model_requests(usage_tokens=(80, 20))
    respond = httpx.MockTransport.handle_async_request
    wire = []

    async def transport(self, request):
        body = json.loads(request.content)
        wire.append((
            request.url.host, body["stream"], body.get("thinking"),
            body.get("reasoning_effort"), request.headers["X-Fixture-Endpoint"],
        ))
        if body["stream"] and request.url.host == "r12.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic rate limit"}})
        return await respond(self, request)

    monkeypatch.setattr(httpx.MockTransport, "handle_async_request", transport)
    recorder = InMemoryModelAttemptRecorder()
    primary = ModelEndpoint("primary", "https://r12.invalid/v1", "test-model", "synthetic", 5)
    backup = ModelEndpoint(
        "fallback-1", "https://api.deepseek.com/v1", "deepseek-flash", "synthetic", 5
    )
    runner = PydanticAIKnowledgeRunner(
        base_url=primary.base_url,
        api_key=primary.api_key,
        model=primary.model,
        fallback_endpoints=((backup.base_url, "synthetic", backup.model),),
        extra_headers={"X-Fixture-Endpoint": "primary"},
        fallback_model_settings={
            "fallback-1": {"extra_headers": {"X-Fixture-Endpoint": "backup"}},
        },
        reasoning_effort="low",
        timeout_seconds=5,
        route_executor=ModelRouteExecutor(endpoints=(primary, backup), recorder=recorder),
    )
    task_id, run_id = uuid4(), uuid4()
    tools = SimpleNamespace(
        evidence={},
        release=SimpleNamespace(knowledge_release_id="fixture"),
        agent_route_context=lambda: {"task_id": task_id, "agent_run_id": run_id},
    )
    assert runner.prepare_research(
        prompt="你好", conversation=(), tools=tools, on_event=lambda _: None
    ) == "conversation"
    chunks = []
    turn = runner.run_stream(prompt="你好", conversation=(), tools=tools, on_delta=chunks.append)
    assert turn.answer == "".join(chunks) == "正常回答"
    assert (turn.model, turn.input_tokens, turn.output_tokens) == ("deepseek-flash", 80, 20)
    assert wire == [
        ("r12.invalid", False, None, "low", "primary"),
        ("r12.invalid", True, None, "low", "primary"),
        ("api.deepseek.com", True, {"type": "enabled"}, "high", "backup"),
    ]
    assert len(accepted) == 2
    planner, rejected, fallback = recorder.list_all()
    assert {(r.task_id, r.agent_run_id) for r in recorder.list_all()} == {(task_id, run_id)}
    assert planner.route_id != rejected.route_id == fallback.route_id
    assert rejected.failure_code == "model_rate_limited"
    assert (planner.input_tokens, planner.output_tokens) == (80, 20)
    # Streaming usage is unavailable when the route is chosen, not a zero-token receipt.
    assert (fallback.input_tokens, fallback.output_tokens) == (None, None)
