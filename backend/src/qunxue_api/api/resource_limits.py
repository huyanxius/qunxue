"""Bound request ingestion and expensive API response lifetimes per process."""

import asyncio
from tempfile import SpooledTemporaryFile
from uuid import uuid4

from starlette.datastructures import Headers
from starlette.responses import JSONResponse


class ResourceLimitsMiddleware:
    def __init__(self, app, *, json_bytes=2 * 1024 * 1024,
                 upload_bytes=101 * 1024 * 1024, body_seconds=120,
                 max_active=32, max_uploads=4):
        self.app = app
        self.json_bytes, self.upload_bytes = json_bytes, upload_bytes
        self.body_seconds = body_seconds
        self.max_active, self.max_uploads = max_active, max_uploads
        self.active = self.uploads = 0

    async def __call__(self, scope, receive, send):
        if (scope["type"] != "http" or not scope.get("path", "").startswith("/api/")
                or scope.get("method") in {"HEAD", "OPTIONS"}
                or scope.get("path") in {"/api/health", "/api/session"}):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        upload = headers.get("content-type", "").lower().startswith("multipart/form-data")
        limit = self.upload_bytes if upload else self.json_bytes

        async def reject(status, code):
            trace = scope.setdefault("state", {}).setdefault("request_id", str(uuid4()))
            await JSONResponse(
                {"error": {"code": code, "message": "请求超出处理限制，请稍后重试或缩小内容。",
                           "trace_id": trace}},
                status_code=status,
                headers={"Cache-Control": "no-store", "Retry-After": "5", "X-Request-ID": trace},
            )(scope, receive, send)

        if scope.get("method") == "GET":
            if self.active >= self.max_active:
                await reject(429, "request_capacity_exceeded")
                return
            self.active += 1
            try:
                await self.app(scope, receive, send)
            finally:
                self.active -= 1
            return

        lengths = headers.getlist("content-length")
        if lengths:
            if (len(lengths) != 1 or not lengths[0].isascii()
                    or not lengths[0].isdigit() or len(lengths[0]) > 12):
                await reject(400, "invalid_content_length")
                return
            if int(lengths[0]) > limit:
                await reject(413, "request_too_large")
                return
        # No await between admission and increment: atomic within the ASGI event loop.
        if self.active >= self.max_active or upload and self.uploads >= self.max_uploads:
            await reject(429, "request_capacity_exceeded")
            return
        self.active += 1
        self.uploads += int(upload)
        try:
            # Disk spooling bounds RAM, and a finite body deadline bounds slow senders.
            with SpooledTemporaryFile(max_size=256 * 1024) as body:
                size = 0
                try:
                    async with asyncio.timeout(self.body_seconds):
                        while True:
                            message = await receive()
                            if message["type"] == "http.disconnect":
                                return
                            chunk = message.get("body", b"")
                            size += len(chunk)
                            if size > limit:
                                await reject(413, "request_too_large")
                                return
                            body.write(chunk)
                            if not message.get("more_body", False):
                                break
                except TimeoutError:
                    await reject(408, "request_body_timeout")
                    return
                body.seek(0)
                remaining, delivered = size, False

                async def replay():
                    nonlocal remaining, delivered
                    if delivered:
                        return await receive()
                    chunk = body.read(min(64 * 1024, remaining))
                    remaining -= len(chunk)
                    delivered = remaining == 0
                    return {"type": "http.request", "body": chunk, "more_body": not delivered}

                await self.app(scope, replay, send)
        finally:
            self.active -= 1
            self.uploads -= int(upload)
