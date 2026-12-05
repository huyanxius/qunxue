"""Bounded same-origin redirects for configured urllib providers; retain proxy support."""

from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


def _origin(url):
    value = urlsplit(url)
    if value.scheme not in {"http", "https"} or not value.hostname or value.username:
        raise ValueError("invalid provider destination")
    return (value.scheme, value.hostname.lower(),
            value.port or (443 if value.scheme == "https" else 80))


class ProviderRedirects(HTTPRedirectHandler):
    max_redirections = 4
    max_repeats = 2

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if _origin(req.full_url) != _origin(newurl):
            raise HTTPError(req.full_url, code,
                            "cross-origin provider redirect denied", headers, fp)
        if code in {307, 308}:
            return Request(newurl, data=req.data, headers=dict(req.headers),
                           origin_req_host=req.origin_req_host, unverifiable=True,
                           method=req.get_method())
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def urlopen(request, *, timeout):
    return build_opener(ProviderRedirects()).open(request, timeout=timeout)
