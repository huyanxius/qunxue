"""Content-free bounded HTTP security telemetry; log routing/retention belongs to the host."""

import json
import logging
import time

from starlette.datastructures import MutableHeaders

logger = logging.getLogger("qunxue.security")


class SecurityEventsMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        status, started = 500, time.monotonic()

        async def observe(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                headers = MutableHeaders(scope=message)
                headers["X-Content-Type-Options"] = "nosniff"
                headers["Referrer-Policy"] = "no-referrer"
                headers["X-Frame-Options"] = "DENY"
            await send(message)

        try:
            await self.app(scope, receive, observe)
        finally:
            if status >= 400:
                # Route template only; no URL/query/body/IP/identity/headers/exception text.
                route = getattr(scope.get("route"), "path", "unmatched")
                event = {"event": "http_rejection", "method": scope.get("method", "")[:10],
                         "route": route[:160], "status": status,
                         "request_id": scope.get("state", {}).get("request_id"),
                         "duration_ms": round((time.monotonic() - started) * 1000)}
                logger.warning(json.dumps(event, separators=(",", ":")))
