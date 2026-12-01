import io
import json
from email.message import Message
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlparse
from urllib.request import HTTPHandler, build_opener
from urllib.response import addinfourl

import pytest

from qunxue_api.adapters import http_no_redirect
from qunxue_api.adapters.research_agent import web_research


@pytest.fixture
def wire(monkeypatch):
    requests, responses = [], []
    reply = {"status": 200, "body": b'{"results":[]}', "location": "/moved"}

    class SyntheticHTTP(HTTPHandler):
        def http_open(self, request):
            requests.append((request, request.timeout))
            headers = Message()
            headers["Location"] = reply["location"]
            response = addinfourl(
                io.BytesIO(reply["body"]), headers, request.full_url, reply["status"]
            )
            response.msg = "Synthetic response"
            responses.append(response)
            return response

    monkeypatch.setattr(
        http_no_redirect,
        "build_opener",
        lambda handler: build_opener(SyntheticHTTP(), handler),
    )
    client = web_research.OpenWebResearchClient(
        search_provider="custom",
        search_base_url="http://configured.internal/api",
        search_timeout_seconds=6,
        profile="generic",
    )
    return client, requests, responses, reply


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
@pytest.mark.parametrize(
    "location",
    [
        "http://unexpected.invalid/collect",
        "http://169.254.169.254/",
        "/moved",
    ],
)
def test_search_redirect_never_requests_the_new_target(wire, status, location):
    client, requests, _, reply = wire
    reply.update(status=status, location=location)
    with pytest.raises(HTTPError) as failure:
        client.search("synthetic-private-query", limit=2)
    assert failure.value.code == status
    failure.value.close()
    assert len(requests) == 1
    assert urlparse(requests[0][0].full_url).hostname == "configured.internal"


def test_search_preserves_encoded_query_timeout_headers_and_result_mapping(wire):
    client, requests, responses, reply = wire
    reply["body"] = json.dumps(
        {
            "results": [
                {
                    "title": "合成研究",
                    "url": "https://example.org/research",
                    "content": "合成摘要",
                }
            ]
        }
    ).encode()
    query = "青年研究 & q=http://localhost/ #合成"
    assert client.search(query, limit=2) == [
        {
            "title": "合成研究",
            "url": "https://example.org/research",
            "snippet": "合成摘要",
        }
    ]
    assert len(requests) == 1
    request, timeout = requests[0]
    parsed = urlparse(request.full_url)
    assert (parsed.hostname, parsed.path, parsed.fragment) == (
        "configured.internal",
        "/api/search",
        "",
    )
    assert parse_qs(parsed.query) == {"q": [query], "limit": ["8"]}
    assert request.get_method() == "GET" and timeout == 6
    assert request.get_header("User-agent") == "QunxueResearchAgent/2.0"
    assert not request.has_header("Authorization")
    assert responses[0].closed


@pytest.mark.parametrize(
    ("body", "error"),
    [
        (b'{"results":[]}' + b" " * (5_000_000 - len(b'{"results":[]}')), None),
        (b" " * 5_000_001, RuntimeError),
        (b"not-json", json.JSONDecodeError),
        (b"[]", RuntimeError),
        (b'{"results":{}}', RuntimeError),
    ],
    ids=["exact-budget", "over-budget", "invalid-json", "non-object", "invalid-results"],
)
def test_search_keeps_response_budget_and_validation(wire, body, error):
    client, requests, responses, reply = wire
    reply["body"] = body
    if error:
        with pytest.raises(error):
            client.search("synthetic")
    else:
        assert client.search("synthetic") == []
    assert len(requests) == 1 and responses[0].closed
