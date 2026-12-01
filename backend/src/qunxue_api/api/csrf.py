"""Validate browser provenance of API mutations before reading their bodies."""

from urllib.parse import urlsplit

from starlette.datastructures import URL, Headers
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from qunxue_api.api.request_id import request_id_for


def _origin(value: str, *, referrer: bool = False) -> tuple[str, str, int] | None:
    if not value or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value):
        return None
    try:
        parts = urlsplit(value)
        if (
            parts.scheme not in {"http", "https"} or not parts.hostname
            or parts.username is not None or parts.password is not None
            or "\\" in value
            or (not referrer and (parts.path or parts.query or parts.fragment))
        ):
            return None
        port = parts.port
        if port == 0:
            return None
        return parts.scheme, parts.hostname.lower(), port if port is not None else (
            443 if parts.scheme == "https" else 80
        )
    except ValueError:
        return None


class RequestOriginMiddleware:
    def __init__(self, app: ASGIApp, *, allowed_origins: list[str]) -> None:
        self.app = app
        self.allowed = {origin for value in allowed_origins if (origin := _origin(value))}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if (
            scope["type"] != "http" or (path != "/api" and not path.startswith("/api/"))
            or scope["method"] in {"GET", "HEAD", "OPTIONS"}
        ):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        origins, referrers = headers.getlist("origin"), headers.getlist("referer")
        if origins or referrers:
            values = origins or referrers
            origin = _origin(values[0], referrer=not origins) if len(values) == 1 else None
            target = URL(scope=scope)
            same_origin = _origin(f"{target.scheme}://{target.netloc}")
            trusted = origin is not None and (origin == same_origin or origin in self.allowed)
        else:
            # Browsers cannot forge this header. Older/no-provenance clients keep
            # the existing authentication contract; this is not API authentication.
            sites = headers.getlist("sec-fetch-site")
            trusted = not sites or sites == ["same-origin"]
        if trusted:
            await self.app(scope, receive, send)
            return
        response = JSONResponse(
            status_code=403,
            content={"error": {"code": "forbidden", "message": "请求来源不受信任。",
                               "trace_id": request_id_for(Request(scope))}},
            headers={"Cache-Control": "no-store"},
        )
        await response(scope, receive, send)
