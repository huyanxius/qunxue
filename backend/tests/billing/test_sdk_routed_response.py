# ruff: noqa: F811
"""Routed endpoint decoder regression tests on the real, offline OpenAI SDK."""

import asyncio
import json
from contextvars import ContextVar
from copy import deepcopy
from uuid import uuid4

import httpx
import pytest
from openai import AsyncOpenAI
from pydantic_ai import Agent
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.providers.openai import OpenAIProvider
from sqlalchemy import text
from test_durable_billing import wallet  # noqa: F401

from qunxue_api.adapters.model.metering import MeteredOpenAIChatModel, OperationScope
from qunxue_api.adapters.model.routing import ModelEndpoint, ModelRouteExecutor
from qunxue_api.adapters.model.token_usage import UnknownTokenUsage
from qunxue_api.adapters.research_agent.sdk_provider import AgentChatModel

_PRIMARY = "https://primary.invalid/v1/"
_FALLBACK = "https://fallback.invalid/v1/"
_PRIMARY_MODEL = "gpt-6.1-sol"
_FALLBACK_MODEL = "gpt-6-luna"
_USAGE = {
    "prompt_tokens": 1000,
    "completion_tokens": 100,
    "total_tokens": 1100,
    "prompt_tokens_details": {"cached_tokens": 40, "cache_write_tokens": 0},
    "completion_tokens_details": {"reasoning_tokens": 20},
}


class _Interrupted(RuntimeError):
    pass


class _FixtureBody(httpx.AsyncByteStream):
    def __init__(self, frames, closed, *, broken):
        self.frames, self.closed, self.broken = frames, closed, broken

    async def __aiter__(self):
        for index, frame in enumerate(self.frames):
            await asyncio.sleep(0)
            if index and self.broken:
                raise httpx.ReadError("synthetic read interruption")
            yield frame

    async def aclose(self):
        self.closed.append(True)


def _response(payload, *, mode, closed):
    prefix = {"id": "synthetic-response", "created": 1, "model": payload["model"]}
    if not payload.get("stream"):
        return httpx.Response(
            200,
            json={
                **prefix,
                "object": "chat.completion",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "OK"},
                        "finish_reason": "stop",
                    }
                ],
                "usage": _USAGE,
            },
        )

    def delta(content=None, reason=None):
        return {
            "choices": [
                {
                    "index": 0,
                    "delta": {"content": content} if content else {},
                    "finish_reason": reason,
                }
            ]
        }

    chunks = [delta("OK")]
    if mode in {"continuous", "stale"}:
        chunks[-1]["usage"] = _USAGE
    if mode == "stale":
        chunks.append(delta(" more"))
    chunks.append(delta(reason="odd_fixture_finish" if mode == "unknown_finish" else "stop"))
    if mode in {"terminal", "unknown_finish", "interrupted", "cancelled"}:
        chunks.append({"choices": [], "usage": _USAGE})
    frames = [
        (
            "data: " + json.dumps({**prefix, "object": "chat.completion.chunk", **chunk}) + "\n\n"
        ).encode()
        for chunk in chunks
    ] + [b"data: [DONE]\n\n"]
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        stream=_FixtureBody(frames, closed, broken=mode == "interrupted"),
    )


def _routed_model(
    http, *, paid, fallback_provider=OpenAIProvider, primary_settings=None, backup_settings=None
):
    def provider(typ, url):
        return typ(
            openai_client=AsyncOpenAI(
                base_url=url, api_key="local-fixture", max_retries=0, http_client=http
            )
        )

    return AgentChatModel(
        _PRIMARY_MODEL,
        provider=provider(OpenAIProvider, _PRIMARY),
        settings={"max_tokens": 150, **(primary_settings or {})},
        require_billing=paid,
        fallback_models={
            "fallback-1": MeteredOpenAIChatModel(
                _FALLBACK_MODEL,
                provider=provider(fallback_provider, _FALLBACK),
                settings={
                    "max_tokens": 150,
                    "openai_continuous_usage_stats": True,
                    **(backup_settings or {}),
                },
                require_billing=paid,
            )
        },
        route_executor=ModelRouteExecutor(
            endpoints=(
                ModelEndpoint("primary", _PRIMARY, _PRIMARY_MODEL, None, 3),
                ModelEndpoint("fallback-1", _FALLBACK, _FALLBACK_MODEL, None, 3),
            ),
            failure_threshold=64,
        ),
    )


async def _completion(agent, *, mode, stream, settings=None):
    if not stream:
        result = await agent.run("synthetic", model_settings=settings)
        answer = result.output
    else:
        async with agent.run_stream("synthetic", model_settings=settings) as result:
            if mode == "cancelled":
                parts = result.stream_text(debounce_by=None)
                try:
                    assert await anext(parts) == "OK"
                finally:
                    await parts.aclose()
                raise _Interrupted()
            answer = await result.get_output()
    usage = result.usage
    return (
        answer,
        result.all_messages()[-1],
        (
            usage.input_tokens,
            usage.output_tokens,
            usage.cache_read_tokens,
            usage.details.get("reasoning_tokens"),
        ),
    )


@pytest.mark.parametrize(
    ("mode", "stream", "enabled", "error"),
    [
        ("terminal", False, True, None),
        ("terminal", True, True, None),
        ("continuous", True, True, None),
        ("continuous", True, False, UnknownTokenUsage),
        ("stale", True, True, UnknownTokenUsage),
        ("missing", True, True, UnknownTokenUsage),
        ("interrupted", True, True, httpx.ReadError),
        ("cancelled", True, True, _Interrupted),
        ("unknown_finish", True, True, None),
    ],
)
def test_selected_decoder_and_paid_terminal_contract(wallet, mode, stream, enabled, error):
    runtime, engine = wallet
    run_id = str(uuid4())
    calls, closed = [], []

    def route(request):
        payload = json.loads(request.content)
        calls.append((request.url.host, payload["model"], payload.get("stream_options")))
        if request.url.host == "primary.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic limiter"}})
        assert request.url.host == "fallback.invalid"
        return _response(payload, mode=mode, closed=closed)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(route), trust_env=False) as http:
            agent = Agent(_routed_model(http, paid=True))
            with OperationScope(
                runtime, user_id="user", run_id=run_id, fingerprint="deep"
            ) as scope:
                result = await _completion(
                    agent,
                    mode=mode,
                    stream=stream,
                    settings=None if enabled else {"openai_continuous_usage_stats": False},
                )
                scope.finish("success")
                return result

    if error:
        with pytest.raises(error):
            asyncio.run(run())
    else:
        answer, response, usage = asyncio.run(run())
        assert (answer, response.model_name, response.provider_url, usage) == (
            "OK",
            _FALLBACK_MODEL,
            _FALLBACK,
            (1000, 100, 40, 20),
        )
        runtime.finish(run_id=run_id, outcome="success")

    assert calls == [
        ("primary.invalid", _PRIMARY_MODEL, {"include_usage": True} if stream else None),
        (
            "fallback.invalid",
            _FALLBACK_MODEL,
            (
                {"include_usage": True, **({"continuous_usage_stats": True} if enabled else {})}
                if stream
                else None
            ),
        ),
    ]
    assert len(closed) == int(stream)
    with engine.connect() as conn:
        attempts = conn.execute(
            text(
                "SELECT endpoint_id, usage_state, billable, input_tokens, output_tokens, "
                "cache_read_tokens, reasoning_tokens FROM billing_attempts ORDER BY created_at"
            )
        ).all()
        rows = conn.execute(text("SELECT points FROM credit_ledger")).scalars().all()
        operation = conn.scalar(text("SELECT status FROM billing_operations"))
    assert len(attempts) == 2 and attempts[0] == ("primary", "unknown", 0, None, None, 0, None)
    if error:
        assert not rows and operation == "error"
        assert attempts[1][2] == 0
        if error is UnknownTokenUsage:
            assert attempts[1][1] == "unknown"
    else:
        assert operation == "success" and len(rows) == 1 and rows[0] < 0
        assert attempts[1] == ("fallback-1", "known", 1, 1000, 100, 40, 20)


def test_parallel_stream_and_nonstream_scopes_have_independent_decoders():
    lane = ContextVar("fixture_sdk_lane")
    count = 12

    async def run():
        waited = 0
        ready = asyncio.Event()

        async def route(request):
            nonlocal waited
            index, closed = lane.get()
            payload = json.loads(request.content)
            if request.url.host == "primary.invalid":
                waited += 1
                if waited == count:
                    ready.set()
                await asyncio.wait_for(ready.wait(), timeout=5)
                if index % 2:
                    return httpx.Response(429, json={"error": {"message": "synthetic limiter"}})
            else:
                assert request.url.host == "fallback.invalid"
            return _response(payload, mode="terminal", closed=closed)

        async with httpx.AsyncClient(transport=httpx.MockTransport(route), trust_env=False) as http:
            model = _routed_model(http, paid=False)

            async def invoke(index):
                closed = []
                token = lane.set((index, closed))
                try:
                    stream = index % 3 != 0
                    result = await _completion(Agent(model), mode="terminal", stream=stream)
                    assert len(closed) == int(stream)
                    return result
                finally:
                    lane.reset(token)

            results = await asyncio.gather(*(invoke(index) for index in range(count)))
        assert waited == count
        return results

    results = asyncio.run(run())
    for index, (answer, response, usage) in enumerate(results):
        expected = (_FALLBACK_MODEL, _FALLBACK) if index % 2 else (_PRIMARY_MODEL, _PRIMARY)
        assert (response.model_name, response.provider_url) == expected
        assert (answer, usage) == ("OK", (1000, 100, 40, 20))


def test_sdk_already_mapped_filter_response_is_not_reprocessed():
    class FixtureAzureProvider(OpenAIProvider):
        @property
        def name(self):
            return "azure"

    def route(request):
        if request.url.host == "primary.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic limiter"}})
        assert request.url.host == "fallback.invalid"
        return httpx.Response(
            400, json={"error": {"error": {"code": "content_filter", "message": "fixture"}}}
        )

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(route), trust_env=False) as http:
            model = _routed_model(http, paid=False, fallback_provider=FixtureAzureProvider)
            return await model.request([], None, ModelRequestParameters())

    response = asyncio.run(run())
    assert (response.finish_reason, response.model_name, response.provider_name) == (
        "content_filter",
        _FALLBACK_MODEL,
        "azure",
    )
    assert response.parts == []


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("override", ["none", "other-key", "same-as-primary", "new-value"])
def test_agent_only_forwards_explicit_call_overrides_to_fallback(stream, override):
    # Agent first merges model.settings into call settings. A direct Model.request()
    # test alone misses this merge and cannot distinguish defaults from overrides.
    primary = {
        "extra_headers": {"X-Fixture": "primary"},
        "extra_body": {"thinking": {"type": "enabled"}},
        "openai_store": True,
    }
    backup = {"extra_headers": {}, "openai_store": False}
    call = {
        "none": None,
        "other-key": {"max_tokens": 149},
        "same-as-primary": deepcopy(primary),
        "new-value": {"extra_headers": {"X-Fixture": "call"}, "openai_store": True},
    }[override]
    before = deepcopy((primary, backup, call))
    requests = []

    def route(request):
        payload = json.loads(request.content)
        requests.append((
            request.url.host, request.headers.get("X-Fixture"), payload.get("thinking"),
            payload.get("store"), payload["max_completion_tokens"],
        ))
        if request.url.host == "primary.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic limiter"}})
        return _response(payload, mode="terminal", closed=[])

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(route), trust_env=False) as http:
            model = _routed_model(
                http, paid=False, primary_settings=primary, backup_settings=backup
            )
            return await _completion(Agent(model), mode="terminal", stream=stream, settings=call)

    answer, response, usage = asyncio.run(run())
    assert (answer, response.provider_url, usage) == ("OK", _FALLBACK, (1000, 100, 40, 20))
    assert (primary, backup, call) == before
    limit = 149 if override == "other-key" else 150
    enabled = {"type": "enabled"}
    assert requests == [
        ("primary.invalid", "call" if override == "new-value" else "primary", enabled, True, limit),
        (
            "fallback.invalid",
            {"same-as-primary": "primary", "new-value": "call"}.get(override),
            enabled if override == "same-as-primary" else None,
            override in {"same-as-primary", "new-value"},
            limit,
        ),
    ]
