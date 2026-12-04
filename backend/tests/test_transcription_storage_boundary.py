import httpx
import pytest

from qunxue_api.adapters.transcription.dashscope import DashScopeTranscriptionProvider
from qunxue_api.modules.transcription import ProcessingLocation


@pytest.mark.parametrize("url", ["http://public.example/x", "https://127.0.0.1/x",
    "https://169.254.169.254/x", "https://[::1]/x", "https://user:pass@example.com/x"])
def test_storage_rejects_unsafe_target_before_transport(url):
    provider = DashScopeTranscriptionProvider(base_url="https://api.example", api_key="synthetic",
        model="test", processing_location=ProcessingLocation.EXTERNAL,
        storage_transport=httpx.MockTransport(lambda request: pytest.fail("unsafe outbound")))
    with pytest.raises(ValueError):
        provider._storage_request("GET", url)


def test_storage_keeps_host_and_rejects_redirect_without_leaking_credentials(monkeypatch):
    monkeypatch.setattr("qunxue_api.adapters.transcription.dashscope._resolve_public_addresses",
                        lambda url: ("8.8.8.8", "1.1.1.1"))
    seen = []

    def handler(request):
        seen.append(request)
        assert request.url.host == "region.storage.example"
        assert "authorization" not in request.headers and "cookie" not in request.headers
        return httpx.Response(307, headers={"Location": "https://127.0.0.1/internal"})

    provider = DashScopeTranscriptionProvider(base_url="https://api.example", api_key="synthetic",
        model="test", processing_location=ProcessingLocation.EXTERNAL,
        storage_transport=httpx.MockTransport(handler))
    with pytest.raises(ValueError, match="redirect"):
        provider._storage_request("GET", "https://region.storage.example/result")
    assert len(seen) == 1
