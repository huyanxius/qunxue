"""Prevent HTTP storage of private API responses without buffering bodies."""

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_PRIVATE_ROOTS = (
    "/api/session", "/api/account", "/api/admin", "/api/agent", "/api/memories",
    "/api/research-tasks",
    "/api/research-documents", "/api/research-document-proposals",
    "/api/shared-knowledge-bases", "/api/shared-knowledge-base-subscriptions",
    "/api/course-profile",
    "/api/material-intake-runs", "/api/match-runs", "/api/decision-sets", "/api/theory-plans",
    "/api/method-plans", "/api/frameworks", "/api/teaching-activities", "/api/roadshow",
)


class PrivateResponseCacheMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or not any(
            path == root or path.startswith(root + "/") for root in _PRIVATE_ROOTS
        ):
            await self.app(scope, receive, send)
            return

        async def send_private(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                headers["Pragma"] = "no-cache"
                headers["Expires"] = "0"
            await send(message)

        await self.app(scope, receive, send_private)
