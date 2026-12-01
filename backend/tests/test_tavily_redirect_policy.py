import io
import json

import pytest
import requests
from requests.adapters import HTTPAdapter
from tavily.errors import InvalidAPIKeyError, UsageLimitExceededError
from tavily.errors import TimeoutError as TavilyTimeoutError

from qunxue_api.adapters.research_agent.web_research import OpenWebResearchClient


@pytest.fixture
def wire(monkeypatch):
    calls, responses, closed = [], [], []
    reply = {"status": 200, "location": "/moved", "timeout": False}
    original_close = requests.Session.close

    class Response(requests.Response):
        def close(self):
            self.was_closed = True
            super().close()

    def send(adapter, request, **kwargs):
        calls.append((request, kwargs))
        assert request.url == "https://api.tavily.com/search"
        if reply["timeout"]:
            raise requests.exceptions.Timeout("synthetic timeout")
        response = Response()
        response.status_code = reply["status"]
        response.url, response.request = request.url, request
        response.headers["Location"] = reply["location"]
        response._content = json.dumps(
            {
                "results": [
                    {
                        "title": "synthetic result",
                        "url": "https://example.org/article",
                        "content": "summary",
                        "raw_content": "synthetic full text",
                    }
                ]
            }
        ).encode()
        response.raw = io.BytesIO(response._content)
        responses.append(response)
        return response

    def close(session):
        closed.append(session)
        original_close(session)

    monkeypatch.setattr(HTTPAdapter, "send", send)
    monkeypatch.setattr(requests.Session, "close", close)
    # SDK reads these optional environment settings; don't inherit real metadata.
    for key in ["TAVILY_HTTP_PROXY", "TAVILY_HTTPS_PROXY", "TAVILY_PROJECT", "TAVILY_ORG_ID"]:
        monkeypatch.delenv(key, raising=False)
    client = OpenWebResearchClient(
        search_provider="tavily",
        search_api_key="synthetic-key",
        search_timeout_seconds=6,
    )
    return client, calls, responses, closed, reply


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
@pytest.mark.parametrize(
    "location",
    [
        "/moved",
        "https://unexpected.invalid/collect",
        "http://169.254.169.254/",
    ],
)
def test_tavily_redirect_stops_before_another_request(wire, status, location):
    client, calls, responses, closed, reply = wire
    reply.update(status=status, location=location)
    with pytest.raises(RuntimeError, match="不允许的重定向") as failure:
        client.search("synthetic private query", limit=2)
    assert location not in str(failure.value) and "synthetic-key" not in str(failure.value)
    assert len(calls) == len(responses) == len(closed) == 1
    assert responses[0].was_closed
    request = calls[0][0]
    assert request.headers["Authorization"] == "Bearer synthetic-key"
    assert json.loads(request.body)["query"] == "synthetic private query"


def test_tavily_real_sdk_keeps_normal_search_and_closes_session(wire):
    client, calls, _, closed, _ = wire
    assert client.search("青年研究 & #synthetic", limit=2) == [
        {
            "title": "synthetic result",
            "url": "https://example.org/article",
            "snippet": "synthetic full text",
        }
    ]
    assert len(calls) == len(closed) == 1
    request, options = calls[0]
    assert request.method == "POST" and options["timeout"] == 6
    assert options["verify"] is True
    assert request.headers["Authorization"] == "Bearer synthetic-key"
    assert json.loads(request.body) == {
        "query": "青年研究 & #synthetic",
        "max_results": 8,
        "include_raw_content": True,
        "topic": "general",
        "language": "zh",
    }


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (401, InvalidAPIKeyError),
        (429, UsageLimitExceededError),
        (503, requests.HTTPError),
    ],
)
def test_tavily_preserves_sdk_errors_and_closes_session(wire, status, error):
    client, calls, _, closed, reply = wire
    reply["status"] = status
    with pytest.raises(error):
        client.search("synthetic")
    assert len(calls) == len(closed) == 1


def test_tavily_timeout_closes_session(wire):
    client, calls, _, closed, reply = wire
    reply["timeout"] = True
    with pytest.raises(TavilyTimeoutError):
        client.search("synthetic")
    assert len(calls) == len(closed) == 1
