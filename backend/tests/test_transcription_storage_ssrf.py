import socket
from unittest.mock import Mock

import httpx
import pytest
import test_web_research_tools

from qunxue_api.adapters.transcription import DashScopeTranscriptionProvider
from qunxue_api.modules.transcription import ProcessingLocation, TranscriptionError

fake_page_transport = pytest.fixture(test_web_research_tools.fake_page_transport.__wrapped__)
URL = "https://bucket.oss-cn-test.aliyuncs.com/transcript.json?signature=synthetic"


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
    ]))
    return DashScopeTranscriptionProvider(
        base_url="https://control.example.invalid/api/v1", api_key="synthetic-control-key",
        model="fixture", processing_location=ProcessingLocation.EXTERNAL,
    )


@pytest.mark.parametrize("url", [
    "http://bucket.oss-cn-test.aliyuncs.com/a", "https://127.0.0.1/a",
    "https://169.254.169.254/a", "https://evil.invalid/a",
    "https://bucket.oss-cn-test.aliyuncs.com.evil.invalid/a",
    "https://user:password@bucket.oss-cn-test.aliyuncs.com/a",
    "https://bucket.oss-cn-test.aliyuncs.com:8443/a", "file:///a",
])
def test_storage_url_rejected_before_dns_or_upload(provider, monkeypatch, url):
    resolve = Mock(side_effect=AssertionError("Invalid target must not resolve"))
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    with pytest.raises(ValueError):
        provider._storage_request("POST", url, limit=100, content=b"synthetic-audio")
    resolve.assert_not_called()


@pytest.mark.parametrize("address", ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "fd00::1"])
def test_mixed_dns_rejected_before_file_transfer(provider, monkeypatch, address):
    monkeypatch.setattr(socket, "getaddrinfo", Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
        (socket.AF_INET6 if ":" in address else socket.AF_INET, socket.SOCK_STREAM,
         socket.IPPROTO_TCP, "", (address, 443)),
    ]))
    called = Mock(side_effect=AssertionError("Must not transfer to mixed DNS"))
    provider._storage_transport = httpx.MockTransport(called)
    with pytest.raises(ValueError):
        provider._storage_request("POST", URL, limit=100, content=b"synthetic-audio")
    called.assert_not_called()


@pytest.mark.parametrize("method", ["POST", "GET"])
@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_storage_does_not_follow_redirects(provider, method, status):
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(status, headers={"Location": "http://127.0.0.1/secret"})

    provider._storage_transport = httpx.MockTransport(handle)
    with pytest.raises(httpx.HTTPStatusError):
        provider._storage_request(method, URL, limit=100)
    assert len(requests) == 1


def test_storage_response_budget_stops_and_closes(provider):
    reads, closed = [], []

    class LargeStream(httpx.SyncByteStream):
        def __iter__(self):
            for index in range(100):
                reads.append(index)
                yield b" " * 65536

        def close(self):
            closed.append(True)

    provider._storage_transport = httpx.MockTransport(lambda request: httpx.Response(
        200, stream=LargeStream(), headers={"Content-Length": "1"},
    ))
    with pytest.raises(ValueError, match="too large"):
        provider._storage_request("GET", URL, limit=65536)
    assert reads == [0, 1] and closed == [True]


def test_storage_approved_ip_and_tls_identity(provider, fake_page_transport):
    fake_page_transport.responses.append(
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"
    )
    assert provider._storage_request("GET", URL, limit=100) == b"{}"
    assert fake_page_transport.dials == [("93.184.216.34", 443)]
    assert fake_page_transport.tls_names == ["bucket.oss-cn-test.aliyuncs.com"]


def test_bad_upload_policy_fails_transcribe_without_sending_audio(provider):
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(200, json={"data": {
            "upload_dir": "synthetic", "upload_host": "https://127.0.0.1/secret",
            "oss_access_key_id": "fixture", "policy": "fixture", "signature": "fixture",
            "x_oss_object_acl": "private", "x_oss_forbid_overwrite": "true",
        }})

    provider._client = httpx.Client(transport=httpx.MockTransport(handle))
    with pytest.raises(TranscriptionError, match="request failed"):
        provider.transcribe(filename="synthetic.wav", media_type="audio/wav", content=b"audio")
    assert len(requests) == 1 and requests[0].method == "GET"


def test_control_client_redirects_remain_disabled_even_if_injected(provider):
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(302, headers={"Location": "http://127.0.0.1/secret"})

    provider._client = httpx.Client(transport=httpx.MockTransport(handle), follow_redirects=True)
    with pytest.raises(TranscriptionError):
        provider.transcribe(filename="synthetic.wav", media_type="audio/wav", content=b"audio")
    assert len(requests) == 1


def test_bad_result_url_is_rejected_by_full_transcribe_flow(provider, monkeypatch):
    monkeypatch.setattr(provider, "_upload", lambda **kwargs: "oss://synthetic/audio")
    monkeypatch.setattr(provider, "_submit", lambda audio: "synthetic-task")
    monkeypatch.setattr(provider, "_wait_for_result", lambda task: "https://169.254.169.254/secret")
    transfer = Mock(side_effect=AssertionError("Forbidden result must never be requested"))
    provider._storage_transport = httpx.MockTransport(transfer)
    with pytest.raises(TranscriptionError, match="request failed"):
        provider.transcribe(filename="synthetic.wav", media_type="audio/wav", content=b"audio")
    transfer.assert_not_called()


def test_storage_network_error_is_reported_without_leaking_the_url(provider, monkeypatch):
    monkeypatch.setattr(provider, "_upload", lambda **kwargs: "oss://synthetic/audio")
    monkeypatch.setattr(provider, "_submit", lambda audio: "synthetic-task")
    monkeypatch.setattr(provider, "_wait_for_result", lambda task: URL)

    def fail(request):
        raise httpx.ConnectTimeout("private signed URL must not be in the public error")

    provider._storage_transport = httpx.MockTransport(fail)
    with pytest.raises(TranscriptionError) as failure:
        provider.transcribe(filename="synthetic.wav", media_type="audio/wav", content=b"audio")
    assert str(failure.value) == "DashScope transcription request failed"


@pytest.mark.parametrize("task_id", ["", ".", ".."])
def test_invalid_poll_identifier_is_rejected_without_control_request(provider, task_id):
    called = Mock(side_effect=AssertionError("Invalid task ID must not be requested"))
    provider._client = httpx.Client(transport=httpx.MockTransport(called))
    with pytest.raises(TranscriptionError, match="invalid task ID"):
        provider._wait_for_result(task_id)
    called.assert_not_called()
