"""The opaque request identity of the current Agent turn, when available."""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from uuid import UUID

_agent_request_id: ContextVar[UUID | None] = ContextVar("agent_request_id", default=None)


@contextmanager
def agent_request_scope(request_id: UUID | None) -> Iterator[None]:
    token = _agent_request_id.set(request_id)
    try:
        yield
    finally:
        _agent_request_id.reset(token)


def current_agent_request_id() -> UUID | None:
    return _agent_request_id.get()
