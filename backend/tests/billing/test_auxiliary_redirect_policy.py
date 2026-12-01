# ruff: noqa: F811
"""Exercise each auxiliary adapter through the real SDK and synthetic HTTP only."""

import asyncio
import json
from datetime import UTC, datetime
from uuid import uuid4

import httpx2
import pytest
from pydantic_ai.exceptions import ModelAPIError
from sqlalchemy import text
from test_durable_billing import wallet  # noqa: F401

from qunxue_api.adapters.model.metering import OperationScope
from qunxue_api.adapters.model.routing import ModelEndpoint
from qunxue_api.adapters.research_agent import course_knowledge, memory_extractor, memory_overview
from qunxue_api.modules.agent_memory import LearningBatch, Memory, MemorySource


@pytest.mark.parametrize("kind", ["extractor", "overview", "course"])
@pytest.mark.parametrize("status", [200, 301, 302, 303, 307, 308])
def test_auxiliary_requests_never_follow_redirects(wallet, monkeypatch, kind, status):
    runtime, engine = wallet
    requests, clients = [], []
    now, source_id = datetime.now(UTC), uuid4()
    content = "synthetic-private-research"
    module = {
        "extractor": memory_extractor,
        "overview": memory_overview,
        "course": course_knowledge,
    }[kind]

    def respond(request):
        requests.append(request)
        body = json.loads(request.content)
        assert content in json.dumps(body)
        if status != 200:
            return httpx2.Response(
                status, headers={"Location": "https://unexpected.invalid/collect"}
            )
        message = {"role": "assistant", "content": "synthetic overview"}
        if kind != "overview":
            output = (
                {
                    "memories": [
                        {
                            "scope": "user",
                            "key": "method",
                            "content": content,
                            "source_message_id": str(source_id),
                            "source_quote": content,
                        }
                    ]
                }
                if kind == "extractor"
                else {
                    "summary": "synthetic summary",
                    "topics": [
                        {
                            "title": "synthetic topic",
                            "summary": "synthetic evidence",
                            "segment_ids": ["0"],
                        }
                    ],
                    "relations": [],
                }
            )
            message = {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "synthetic-output",
                        "type": "function",
                        "function": {
                            "name": body["tools"][0]["function"]["name"],
                            "arguments": json.dumps(output),
                        },
                    }
                ],
            }
        return httpx2.Response(
            200,
            json={
                "id": "synthetic-response",
                "object": "chat.completion",
                "created": 1,
                "model": "gpt-6-luna",
                "choices": [
                    {
                        "index": 0,
                        "message": message,
                        "finish_reason": "stop" if kind == "overview" else "tool_calls",
                    }
                ],
                "usage": {
                    "prompt_tokens": 80,
                    "completion_tokens": 20,
                    "total_tokens": 100,
                    "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                },
            },
        )

    original = module.DefaultAsyncHttpxClient

    def transport_client(**kwargs):
        # Keep the production redirect setting; replace only the network transport.
        client = original(**kwargs, transport=httpx2.MockTransport(respond), trust_env=False)
        clients.append(client)
        return client

    monkeypatch.setattr(module, "DefaultAsyncHttpxClient", transport_client)
    options = dict(
        base_url="http://configured.internal/v1",
        api_key="synthetic-key",
        model="gpt-6-luna",
        timeout_seconds=7,
        extra_headers={"X-Provider-Key": "synthetic-extra"},
    )

    async def invoke():
        if kind == "extractor":
            return await module.PydanticMemoryExtractor(**options).extract(
                LearningBatch(
                    conversation_id=uuid4(),
                    user_id=uuid4(),
                    task_id=None,
                    lease_token="synthetic",
                    through_sequence=1,
                    sources=(MemorySource(source_id, content, now, 1),),
                    scopes=(),
                    memories=(),
                    usage_day="2026-12-01",
                )
            )
        if kind == "overview":
            return await module.PydanticMemoryOverview(**options).summarize(
                (
                    Memory(
                        memory_id=uuid4(),
                        user_id=uuid4(),
                        task_id=None,
                        key="method",
                        content=content,
                        origin="manual",
                        version=1,
                        created_at=now,
                        updated_at=now,
                    ),
                )
            )
        endpoint = ModelEndpoint(
            "primary",
            options["base_url"],
            options["model"],
            options["api_key"],
            7,
            extra_headers=options["extra_headers"],
        )
        return await module.CourseKnowledgeGenerator((endpoint,))._generate_at_endpoint(
            endpoint,
            [{"segment_id": str(source_id), "text": content}],
        )

    with OperationScope(
        runtime, user_id="user", run_id=str(uuid4()), fingerprint="synthetic"
    ) as scope:
        if status != 200:
            with pytest.raises(ModelAPIError):
                asyncio.run(invoke())
        else:
            result = asyncio.run(invoke())
            if kind == "extractor":
                candidates, input_tokens, output_tokens = result
                assert candidates[0].source_message_id == source_id
                assert (input_tokens, output_tokens) == (80, 20)
            elif kind == "overview":
                assert result == "synthetic overview"
            else:
                assert result["topics"][0]["segment_ids"] == [str(source_id)]
            scope.finish("success")

    assert len(requests) == len(clients) == 1
    assert clients[0].follow_redirects is False and clients[0].is_closed
    assert str(requests[0].url) == "http://configured.internal/v1/chat/completions"
    assert requests[0].headers["Authorization"] == "Bearer synthetic-key"
    assert requests[0].headers["X-Provider-Key"] == "synthetic-extra"
    assert requests[0].method == "POST"
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT outcome, usage_state FROM billing_attempts")).all()
        assert rows == [("success", "known") if status == 200 else ("error", "unknown")]
