"""A delivery export stays bound to the version it first selected."""

import json
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import ContextVar
from hashlib import sha256
from threading import Event
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from test_research_analysis_api import _authenticate
from test_research_document_completion_evidence import (
    _DocumentSetup,
    _establish_document,
    _key,
    _restore,
)
from test_research_document_revision_race import _save_body

from qunxue_api.adapters.sqlite.research_document_model import ResearchDocumentVersionRow
from qunxue_api.modules.research_framework import ResearchDocumentService

_NEW_BODY = "合成验收：另一处会话刚确认的第二版正文。"
_NOT_EXPORTABLE = "only the latest confirmed document version can be exported"


def _success(response, snapshot, *, newest: bool):
    assert response.status_code == 200, response.text
    UUID(response.headers["X-Request-ID"])
    body = response.json()
    version = snapshot["version"]
    assert body["version"] == body["manifest"]["formal_document"]["version"] == version
    assert body["manifest"]["document_identity"] == {
        "document_id": snapshot["document_id"],
        "revision_id": snapshot["revision_id"],
        "version": version,
    }
    assert body["filename"] == f"research-framework-v{version}.md"
    assert f"\nversion: {version}\n" in body["markdown"].split("---", 2)[1]
    assert (_NEW_BODY in body["markdown"]) is newest
    content = body["manifest"]["formal_document"]["sections"][0]["content"]
    assert content == snapshot["sections"][0]["content"]
    assert content in body["markdown"]
    assert (content == _NEW_BODY) is newest
    return body


def _error(response, status: int, code: str, message: str | None = None) -> None:
    assert response.status_code == status
    UUID(response.headers["X-Request-ID"])
    body = response.json()["error"]
    UUID(body["trace_id"])
    assert body["code"] == code
    if message is not None:
        assert body["message"] == message


@pytest.mark.parametrize("explicit", [False, True], ids=["legacy-implicit", "explicit"])
def test_export_never_mixes_revisions_when_another_session_confirms(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Callable[[str, object], None],
    explicit: bool,
) -> None:
    setup = _DocumentSetup(client)
    _establish_document(setup)
    path = setup.final_document_url
    assert path is not None
    initial = client.get(path).json()
    assert initial["status"] == "confirmed"
    export_path = f"{path}/export"
    selected = {"version": initial["version"]} if explicit else {}
    database = client.app.state.database

    # Record SQL only inside these real HTTP export requests, including auth.
    active = ContextVar[list[str] | None]("export_sql", default=None)
    observations: list[list[str]] = []

    async def observed_app(scope, receive, send):
        statements: list[str] = []
        token = active.set(statements)
        try:
            await client.app(scope, receive, send)
        finally:
            active.reset(token)
            observations.append(statements)

    def record_sql(_conn, _cur, statement, _params, context, _many):
        statements = active.get()
        if statements is not None:
            if context.isinsert or context.isupdate or context.isdelete:
                statements.append("DML")
            else:
                statements.append(statement.split(None, 1)[0].upper())

    owner = client.get("/api/session").json()
    writer = TestClient(client.app)
    signed = writer.post(
        "/api/session/login",
        headers=_key("export-writer"),
        json={"email": owner["user"]["email"], "password": "research-pass-123"},
    )
    assert signed.status_code == 200, signed.text
    assert signed.json()["session_id"] != owner["session_id"]
    assert signed.json()["user"]["user_id"] == owner["user"]["user_id"]

    other = TestClient(client.app)
    _authenticate(other, email="other-synthetic-export-owner@example.invalid")
    reader = TestClient(observed_app, cookies=client.cookies)
    writer_reader = TestClient(observed_app, cookies=writer.cookies)

    started, resume = Event(), Event()
    original_render = ResearchDocumentService.export_markdown

    def pause_after_application_selected(service, *, document_id, version=None):
        if document_id == UUID(initial["document_id"]) and not started.is_set():
            # Application ownership/current-framework checks have run. Only
            # scheduling changes here; the real renderer and database still run.
            started.set()
            assert resume.wait(15), "synthetic write did not complete"
        return original_render(service, document_id=document_id, version=version)

    @contextmanager
    def observe_sql():
        event.listen(database.engine, "before_cursor_execute", record_sql)
        try:
            yield
        finally:
            event.remove(database.engine, "before_cursor_execute", record_sql)

    with observe_sql():
        a = _success(reader.get(export_path), initial, newest=False)
        assert _success(
            reader.get(export_path, params={"version": initial["version"]}), initial, newest=False
        ) == a
        _error(TestClient(observed_app).get(export_path), 401, "unauthenticated")
        _error(
            TestClient(observed_app, cookies=other.cookies).get(export_path),
            404, "not_found", "Research document was not found.",
        )

        with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=1) as pool:
            patch.setattr(
                ResearchDocumentService, "export_markdown", pause_after_application_selected
            )
            pending = pool.submit(reader.get, export_path, params=selected)
            try:
                assert started.wait(15), "the real export did not reach its renderer"
                draft = _restore(writer, path, initial)
                assert draft["version"] == initial["version"] + 1
                _error(writer_reader.get(export_path), 409, "validation_error", _NOT_EXPORTABLE)
                updated = writer.patch(
                    path, headers=_key("export-new-body"), json=_save_body(draft, _NEW_BODY)
                )
                assert updated.status_code == 200, updated.text
                approved = writer.post(
                    f"{path}/confirm",
                    headers=_key("export-new-confirm"),
                    json={"expected_version": updated.json()["version"]},
                )
                assert approved.status_code == 200, approved.text
                newer = approved.json()
            finally:
                resume.set()
            race = pending.result(timeout=15)

        assert newer["status"] == "confirmed"
        assert newer["version"] == initial["version"] + 3
        latest = _success(reader.get(export_path), newer, newest=True)
        assert _success(
            reader.get(export_path, params={"version": newer["version"]}), newer, newest=True
        ) == latest
        _error(
            reader.get(export_path, params={"version": initial["version"]}),
            409, "validation_error", _NOT_EXPORTABLE,
        )

    row = ResearchDocumentVersionRow
    with database.session() as db:
        versions = list(db.scalars(
            select(row.version)
            .where(row.document_id == initial["document_id"])
            .order_by(row.version)
        ))
    assert versions == list(range(1, newer["version"] + 1))
    writes = {"DML", "INSERT", "UPDATE", "DELETE", "REPLACE", "CREATE", "DROP", "ALTER"}
    assert len(observations) == 9
    assert sum(batch.count("SELECT") for batch in observations) > 0
    assert all(writes.isdisjoint(batch) for batch in observations)

    UUID(race.headers["X-Request-ID"])
    observed = {"status": race.status_code}
    if race.status_code == 200:
        data = race.json()
        observed.update({
            "outer_version": data["version"],
            "manifest_version": data["manifest"]["formal_document"]["version"],
            "header_version": int(data["markdown"].split("\nversion: ", 1)[1].splitlines()[0]),
            "body_contains_old_text": initial["sections"][0]["content"] in data["markdown"],
            "body_contains_new_text": _NEW_BODY in data["markdown"],
        })
    openapi_digest = sha256(json.dumps(client.app.openapi(), sort_keys=True).encode()).hexdigest()
    receipt = {
        "explicit": explicit,
        "a": initial["version"],
        "b": newer["version"],
        "race": observed,
        "stable_interpretations_equal": True,
        "request_ids_valid": True,
        "export_requests": len(observations),
        "export_writes": 0,
        "revisions": len(versions),
        "openapi_sha256": openapi_digest,
    }
    record_property("export_version_binding", json.dumps(receipt, sort_keys=True))
    _error(race, 409, "validation_error", _NOT_EXPORTABLE)
