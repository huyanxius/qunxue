"""Mounted behavior and connection ownership of research intake resources."""

from collections.abc import Iterator
from contextlib import contextmanager
from threading import get_ident
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Connection, Engine
from test_research_start_journey import (
    _confirmation_payload,
    _persist_completed_turn_proposal,
    _register,
)


@contextmanager
def _capture(
    engine: Engine, *, same_thread: bool = False
) -> Iterator[list[tuple[Connection, str]]]:
    statements: list[tuple[Connection, str]] = []
    thread = get_ident()

    def observe(
        connection: Connection, _cursor, statement: str, _parameters, _context, _many
    ) -> None:
        if not same_thread or get_ident() == thread:
            statements.append((connection, statement.lower()))

    event.listen(engine, "before_cursor_execute", observe)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", observe)


def test_mounting_each_intake_scope_does_not_issue_sql(client: TestClient) -> None:
    app = client.app
    with _capture(app.state.database.engine, same_thread=True) as statements:
        with app.state.research_task_service_scope():
            pass
        with app.state.phenomenon_service_scope():
            pass
        with app.state.phenomenon_extraction_scope(user_id=uuid4(), run_id=uuid4(), payload={}):
            pass
        with app.state.research_start_application_scope():
            pass
        with app.state.disciplinary_agent_scope():
            pass
    assert statements == []


def test_agent_handoff_confirmation_uses_one_connection_and_replay_does_not_write(
    client: TestClient,
) -> None:
    engine = client.app.state.database.engine
    user_id = _register(client)
    proposal = _persist_completed_turn_proposal(client, user_id=user_id)
    endpoint = f"/api/agent/research-start-proposals/{proposal['proposal_id']}/confirm"
    headers = {"Idempotency-Key": "research-intake-confirmation-replay"}
    payload = _confirmation_payload(proposal)
    tables = (
        "research_tasks",
        "phenomenon_states",
        "research_start_proposals",
        "research_start_confirmations",
    )

    def intake_writes(statements: list[tuple[Connection, str]]) -> list[tuple[Connection, str]]:
        return [
            (connection, statement)
            for connection, statement in statements
            if statement.startswith(("insert ", "update ", "delete "))
            and any(table in statement for table in tables)
        ]

    with _capture(engine) as first_statements:
        confirmed = client.post(endpoint, headers=headers, json=payload)
    assert confirmed.status_code == 201, confirmed.text
    writes = intake_writes(first_statements)
    assert all(any(table in statement for _, statement in writes) for table in tables)
    assert len({connection for connection, _ in writes}) == 1

    with _capture(engine) as replay_statements:
        replay = client.post(endpoint, headers=headers, json=payload)
    assert replay.status_code == 201, replay.text
    assert replay.json() == confirmed.json()
    assert not intake_writes(replay_statements)

    task_id = confirmed.json()["task_id"]
    navigation = client.get(f"/api/research-tasks/{task_id}/navigation")
    assert navigation.status_code == 200
    assert navigation.json() == confirmed.json()["navigation"]
