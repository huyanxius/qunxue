"""Configured provider requests must not inherit a server-selected destination."""

from urllib.request import HTTPRedirectHandler, Request, build_opener


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def urlopen(request: Request, *, timeout: float):
    # Preserve urllib's existing TLS/proxy semantics. A redirect raises HTTPError
    # through the normal handler instead of forwarding credentials or payloads.
    return build_opener(_RejectRedirects()).open(request, timeout=timeout)
