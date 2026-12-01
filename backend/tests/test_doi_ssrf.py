import json
import socket
from unittest.mock import Mock

import httpx
import pytest
import test_web_research_tools
from httpx import Client as HttpxClient
from test_agent_memory import project, register

from qunxue_api.adapters.research_materials import doi
from qunxue_api.modules.research_materials import DoiMetadataUnavailable

fake_page_transport = pytest.fixture(test_web_research_tools.fake_page_transport.__wrapped__)


@pytest.fixture
def transport(monkeypatch):
    requests = []
    response = {"status": 200, "body": json.dumps({"message": {"title": ["Synthetic"]}}).encode()}
    original_client = httpx.Client

    def handle(request):
        requests.append(request)
        return httpx.Response(response["status"], content=response["body"],
                              headers=response.get("headers", {}))

    def client(**kwargs):
        assert kwargs["timeout"] == 8 and kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        assert kwargs["verify"].check_hostname
        return original_client(transport=httpx.MockTransport(handle), **kwargs)

    monkeypatch.setattr(doi.httpx, "Client", client)
    monkeypatch.setattr(socket, "getaddrinfo", Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
    ]))
    return requests, response


def test_fixed_crossref_destination_and_encoded_doi(transport):
    requests, _ = transport
    value = doi.CrossrefDoiMetadataResolver().resolve("10.1234/abc?x=http://127.0.0.1/#test")
    assert value.title == "Synthetic"
    request = requests[0]
    assert request.url.host == "93.184.216.34" and request.url.scheme == "https"
    assert request.headers["Host"] == "api.crossref.org"
    assert request.extensions["sni_hostname"] == "api.crossref.org"
    assert request.url.query == b""
    assert b"%3F" in request.url.raw_path and b"%23" in request.url.raw_path


@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "fd00::1"])
def test_restricted_or_mixed_dns_never_connects(monkeypatch, transport, address):
    requests, _ = transport
    monkeypatch.setattr(socket, "getaddrinfo", Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
        (socket.AF_INET6 if ":" in address else socket.AF_INET, socket.SOCK_STREAM,
         socket.IPPROTO_TCP, "", (address, 443)),
    ]))
    with pytest.raises(DoiMetadataUnavailable):
        doi.CrossrefDoiMetadataResolver().resolve("10.1234/test")
    assert requests == []


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_redirect_is_rejected_without_following_location(transport, status):
    requests, response = transport
    response.update(status=status, headers={"Location": "http://169.254.169.254/secret"})
    with pytest.raises(DoiMetadataUnavailable):
        doi.CrossrefDoiMetadataResolver().resolve("10.1234/test")
    assert len(requests) == 1


@pytest.mark.parametrize("body", [b"x" * (1024 * 1024 + 1), b"not-json", b"[]"],
                         ids=["oversized", "invalid-json", "wrong-shape"])
def test_oversize_or_invalid_metadata_is_unavailable(transport, body):
    _, response = transport
    response["body"] = body
    with pytest.raises(DoiMetadataUnavailable):
        doi.CrossrefDoiMetadataResolver().resolve("10.1234/test")


@pytest.mark.parametrize("url", [
    "http://api.crossref.org/works/a", "https://evil.invalid/works/a",
    "https://api.crossref.org:8443/works/a", "https://api.crossref.org/other",
    "https://api.crossref.org/works/a?target=localhost",
])
def test_fixed_endpoint_validation_precedes_network(transport, url):
    requests, _ = transport
    with pytest.raises(DoiMetadataUnavailable):
        doi.CrossrefDoiMetadataResolver._default_fetch_json(url)
    assert requests == []


def test_crossref_dials_approved_ip_and_preserves_tls_identity(monkeypatch, fake_page_transport):
    monkeypatch.setattr(socket, "getaddrinfo", Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
    ]))
    fake_page_transport.responses.append(
        b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n'
        b'{"message":{"title":["Synthetic TLS"]}}'
    )
    assert doi.CrossrefDoiMetadataResolver().resolve("10.1234/test").title == "Synthetic TLS"
    assert fake_page_transport.dials == [("93.184.216.34", 443)]
    assert fake_page_transport.tls_names == ["api.crossref.org"]
    request = next(raw for raw in fake_page_transport.requests if raw.startswith(b"GET "))
    assert b"\r\nhost: api.crossref.org\r\n" in request.lower()


def test_redirect_failure_maps_to_existing_api_503(plain_client, transport):
    client = plain_client
    register(client)
    task_id = project(client)
    requests, response = transport
    response.update(status=302, headers={"Location": "http://127.0.0.1/secret"})
    result = client.get(f"/api/research-tasks/{task_id}/material-archive/doi",
                        params={"doi": "10.1234/test"})
    assert result.status_code == 503
    assert result.json()["error"]["code"] == "doi_metadata_unavailable"
    assert "127.0.0.1" not in result.text
    assert len(requests) == 1


def test_network_failure_is_unavailable_and_does_not_retry_arbitrary_hosts(monkeypatch, transport):
    class Failure:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def stream(self, *args, **kwargs):
            raise httpx.ConnectTimeout("synthetic connection failure")

    monkeypatch.setattr(doi.httpx, "Client", lambda **kwargs: Failure())
    with pytest.raises(DoiMetadataUnavailable, match="unavailable"):
        doi.CrossrefDoiMetadataResolver().resolve("10.1234/test")


def test_stream_limit_stops_reading_and_closes_response(monkeypatch, transport):
    reads = []
    closed = []

    class LargeStream(httpx.SyncByteStream):
        def __iter__(self):
            for index in range(100):
                reads.append(index)
                yield b" " * 65536

        def close(self):
            closed.append(True)

    def client(**kwargs):
        # Use the constructor captured before monkeypatching, never live sockets.
        del kwargs
        return HttpxClient(transport=httpx.MockTransport(lambda request: httpx.Response(
            200, stream=LargeStream(), headers={"Content-Length": "1"},
        )))

    monkeypatch.setattr(doi.httpx, "Client", client)
    with pytest.raises(DoiMetadataUnavailable):
        doi.CrossrefDoiMetadataResolver().resolve("10.1234/test")
    assert len(reads) == 17  # The first chunk beyond the 1 MiB limit, not all 100.
    assert closed == [True]
