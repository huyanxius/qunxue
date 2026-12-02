"""Own cooperative Agent stop for the entire ASGI response, including stalled sends."""

from collections.abc import AsyncIterator
from threading import Event

from fastapi.responses import StreamingResponse
from starlette.types import Receive, Scope, Send


class AgentEventStreamResponse(StreamingResponse):
    def __init__(self, events: AsyncIterator[str], *, cancel_event: Event) -> None:
        self._cancel_event = cancel_event
        super().__init__(
            events,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            # A disconnected ASGI send may leave the iterator suspended at a
            # yield. Signal the worker without waiting for iterator collection.
            self._cancel_event.set()
