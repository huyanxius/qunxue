from urllib.error import HTTPError
from urllib.request import Request

import pytest

from qunxue_api.adapters.provider_http import ProviderRedirects


@pytest.mark.parametrize("code", [307, 308])
def test_same_origin_preserves_post_and_authorization(code):
    request = Request("https://provider.example/v1", data=b"synthetic-private",
                      headers={"Authorization": "Bearer synthetic"}, method="POST")
    redirected = ProviderRedirects().redirect_request(
        request, None, code, "redirect", {}, "https://provider.example/v2")
    assert redirected.data == request.data and redirected.get_method() == "POST"
    assert redirected.get_header("Authorization") == "Bearer synthetic"


@pytest.mark.parametrize("target", ["https://other.example/v2", "http://provider.example/v2",
    "https://provider.example:444/v2", "https://user@provider.example/v2"])
def test_unapproved_origin_never_receives_request(target):
    with pytest.raises((HTTPError, ValueError)):
        request = Request("https://provider.example/v1", data=b"private")
        ProviderRedirects().redirect_request(request, None, 307, "redirect", {}, target)
