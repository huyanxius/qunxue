import asyncio
import io
from email.message import Message
from urllib.error import HTTPError
from urllib.request import HTTPHandler, Request, build_opener
from urllib.response import addinfourl

import httpx
import httpx2
import pytest
from openai import APIStatusError, AsyncOpenAI, DefaultAsyncHttpxClient

from qunxue_api.adapters import http_no_redirect
from qunxue_api.adapters.model import OpenAICompatibleModelProvider
from qunxue_api.adapters.model.types import ModelProviderFailure
from qunxue_api.adapters.research_agent import pydantic_runner
from qunxue_api.adapters.research_agent.embedding import (
    EmbeddingProviderError,
    OpenAICompatibleEmbeddingProvider,
)
from qunxue_api.adapters.research_agent.reranker import (
    RerankerProviderError,
    SiliconFlowRerankerProvider,
)


@pytest.fixture
def wire(monkeypatch):
    requests = []
    reply = {"status": 302, "body": b"", "location": "http://unexpected.invalid/collect"}

    class SyntheticHTTP(HTTPHandler):
        def http_open(self, request):
            requests.append(request)
            headers = Message()
            headers["Location"] = reply["location"]
            response = addinfourl(
                io.BytesIO(reply["body"]), headers, request.full_url, reply["status"]
            )
            response.msg = "Synthetic response"
            return response

    # Exercise urllib's real redirect/error processors; no socket handler runs.
    monkeypatch.setattr(
        http_no_redirect,
        "build_opener",
        lambda handler: build_opener(
            SyntheticHTTP(),
            handler,
        ),
    )
    return requests, reply


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_urllib_redirect_never_creates_a_second_request(wire, status):
    requests, reply = wire
    reply["status"] = status
    with pytest.raises(HTTPError) as failure:
        http_no_redirect.urlopen(
            Request(
                "http://configured.internal/v1",
                data=b"synthetic-private-content",
                headers={
                    "Authorization": "Bearer synthetic-key",
                    "X-Provider-Key": "synthetic-extra",
                },
            ),
            timeout=2,
        )
    assert failure.value.code == status
    failure.value.close()
    assert len(requests) == 1
    assert requests[0].full_url == "http://configured.internal/v1"
    assert requests[0].data == b"synthetic-private-content"
    assert requests[0].get_header("Authorization") == "Bearer synthetic-key"
    assert requests[0].get_header("X-provider-key") == "synthetic-extra"


def test_urllib_normal_request_preserves_post_body(wire):
    requests, reply = wire
    reply.update(status=200, body=b'{"synthetic":true}')
    with http_no_redirect.urlopen(
        Request("http://configured.internal/v1", data=b"input"), timeout=2
    ) as response:
        assert response.read() == reply["body"]
    assert requests[0].get_method() == "POST"


def test_urllib_forwards_timeout(monkeypatch):
    calls = []
    request = Request("http://configured.internal/v1")
    sentinel = object()

    class Opener:
        def open(self, received, *, timeout):
            calls.append((received, timeout))
            return sentinel

    monkeypatch.setattr(http_no_redirect, "build_opener", lambda handler: Opener())
    assert http_no_redirect.urlopen(request, timeout=7.5) is sentinel
    assert calls == [(request, 7.5)]


@pytest.mark.parametrize("kind", ["model", "embedding", "reranker"])
def test_adapters_keep_stable_failure_without_redirect(wire, kind):
    requests, _ = wire
    options = dict(
        base_url="http://configured.internal/v1",
        api_key="synthetic-key",
        model="fixture",
        timeout_seconds=2,
    )
    if kind == "model":
        provider = OpenAICompatibleModelProvider(**options, capability_tier="base")
        expected = ModelProviderFailure

        def action():
            return provider.extract_phenomenon(
                raw_input="synthetic-private-content",
                research_intent=None,
                context=None,
            )
    elif kind == "embedding":
        expected = EmbeddingProviderError

        def action():
            return OpenAICompatibleEmbeddingProvider(**options).embed_query("synthetic")
    else:
        expected = RerankerProviderError

        def action():
            return SiliconFlowRerankerProvider(**options).rerank(
                query="synthetic",
                documents=["private"],
                top_n=1,
            )

    with pytest.raises(expected) as failure:
        action()
    assert "unexpected.invalid" not in str(failure.value)
    assert "synthetic-key" not in str(failure.value)
    assert len(requests) == 1


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_model_probe_rejects_redirects(status):
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(status, headers={"Location": "http://unexpected.invalid/collect"})

    provider = OpenAICompatibleModelProvider(
        base_url="http://configured.internal/v1",
        api_key="synthetic-key",
        model="fixture",
        timeout_seconds=2,
        capability_tier="base",
        probe_transport=httpx.MockTransport(handle),
    )
    with pytest.raises(ModelProviderFailure):
        asyncio.run(provider.probe())
    assert len(requests) == 1 and requests[0].url.host == "configured.internal"


def test_agent_primary_and_fallback_clients_disable_redirects(monkeypatch):
    clients = []
    original = pydantic_runner.AsyncOpenAI

    def capture(**kwargs):
        client = original(**kwargs)
        clients.append(client)
        return client

    monkeypatch.setattr(pydantic_runner, "AsyncOpenAI", capture)
    pydantic_runner.PydanticAIKnowledgeRunner(
        base_url="http://configured.internal/v1",
        api_key="synthetic-key",
        model="fixture",
        timeout_seconds=2,
        fallback_endpoints=(("http://backup.internal/v1", "synthetic-backup", "fixture"),),
    )
    assert len(clients) == 2
    assert all(client._client.follow_redirects is False for client in clients)

    async def close():
        for client in clients:
            await client.close()

    asyncio.run(close())


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_sdk_no_redirect_transport_does_not_replay_payload(status):
    requests = []

    async def handle(request):
        requests.append(request)
        return httpx2.Response(status, headers={"Location": "http://unexpected.invalid/collect"})

    async def run():
        async with AsyncOpenAI(
            base_url="http://configured.internal/v1",
            api_key="synthetic-key",
            max_retries=0,
            http_client=DefaultAsyncHttpxClient(
                follow_redirects=False,
                transport=httpx2.MockTransport(handle),
            ),
        ) as client:
            with pytest.raises(APIStatusError):
                await client.chat.completions.create(
                    model="fixture",
                    messages=[{"role": "user", "content": "private-synthetic"}],
                )

    asyncio.run(run())
    assert len(requests) == 1 and requests[0].url.host == "configured.internal"
