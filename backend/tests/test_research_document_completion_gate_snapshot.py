"""The completion gate checks and describes the same authorized document revision."""

import json
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from threading import Event
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from test_research_document_completion_evidence import (
    _DocumentSetup,
    _establish_document,
    _key,
    _restore,
)
from test_research_document_revision_race import _save_body

from qunxue_api.application import research_documents as documents
from qunxue_api.application.research_documents import ResearchDocumentApplication


def test_completion_gate_checks_one_authorized_revision(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Callable[[str, object], None],
) -> None:
    setup = _DocumentSetup(client)
    _establish_document(setup)
    path = setup.final_document_url
    assert path is not None
    starting = client.get(path).json()
    assert starting["status"] == "confirmed"
    owner = client.get("/api/session").json()
    writer = TestClient(client.app)
    signed = writer.post(
        "/api/session/login",
        headers=_key("gate-writer"),
        json={"email": owner["user"]["email"], "password": "research-pass-123"},
    )
    assert signed.status_code == 200, signed.text
    assert signed.json()["user"]["user_id"] == owner["user"]["user_id"]
    assert signed.json()["session_id"] != owner["session_id"]

    def check_export(snapshot):
        response = writer.get(f"{path}/export", params={"version": snapshot["version"]})
        assert response.status_code == 200, response.text
        assert response.json()["manifest"]["document_identity"] == {
            "document_id": snapshot["document_id"],
            "revision_id": snapshot["revision_id"],
            "version": snapshot["version"],
        }

    check_export(starting)
    active = ContextVar("completion_gate_observation", default=None)
    rows = []

    async def observed(scope, receive, send):
        observed_read = {"selected": [], "assembled": [], "document_reads": 0, "writes": 0}
        token = active.set(observed_read)
        try:
            await client.app(scope, receive, send)
        finally:
            active.reset(token)
            rows.append(observed_read)

    reader = TestClient(observed, cookies=client.cookies)
    database = client.app.state.database
    paused, release = Event(), Event()
    pause_next = False
    original_authorize = ResearchDocumentApplication._require_current_document
    original_manifest = documents._export_manifest

    def observe_authorized(application, snapshot, *, user_id):
        original_authorize(application, snapshot, user_id=user_id)
        read = active.get()
        if read is not None:
            read["selected"].append((snapshot.version, str(snapshot.revision_id)))
            if pause_next and not paused.is_set():
                paused.set()
                assert release.wait(20), "other ordinary editor did not finish its version"

    def observe_manifest(*args, **kwargs):
        read = active.get()
        if read is not None:
            snapshot = kwargs["document"]
            read["assembled"].append((snapshot.version, str(snapshot.revision_id)))
        return original_manifest(*args, **kwargs)

    def observe_sql(_conn, _cur, statement, _params, context, _many):
        read = active.get()
        if read is not None:
            verb = statement.split(None, 1)[0].upper()
            dml = context.isinsert or context.isupdate or context.isdelete
            if dml or verb in {"INSERT", "UPDATE", "DELETE", "REPLACE", "CREATE", "DROP", "ALTER"}:
                read["writes"] += 1
            elif verb == "SELECT" and "research_document_versions.sections" in statement.lower():
                read["document_reads"] += 1

    def load_gate():
        response = reader.get(f"{path}/completion-gate")
        assert response.status_code == 200, response.text
        UUID(response.headers["X-Request-ID"])
        return response.json()

    event.listen(database.engine, "before_cursor_execute", observe_sql)
    try:
        with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=1) as pool:
            # Only record execution and control scheduling after the real ownership check.
            # The confirmation, reads, readiness rules and SQLite writes run unmodified.
            patch.setattr(
                ResearchDocumentApplication, "_require_current_document", observe_authorized
            )
            patch.setattr(documents, "_export_manifest", observe_manifest)
            steady_a = load_gate()
            pause_next = True
            pending = pool.submit(load_gate)
            try:
                assert paused.wait(20), "completion gate did not select its starting revision"
                draft = _restore(writer, path, starting)
                saved = writer.patch(
                    path,
                    headers=_key("gate-edited"),
                    json=_save_body(draft, "另一编辑视图补充的合成论述。"),
                )
                assert saved.status_code == 200, saved.text
                approved = writer.post(
                    f"{path}/confirm",
                    headers=_key("gate-confirmed"),
                    json={"expected_version": saved.json()["version"]},
                )
                assert approved.status_code == 200, approved.text
                newer = approved.json()
                check_export(newer)
            finally:
                release.set()
            held = pending.result(timeout=20)
            steady_b = load_gate()
    finally:
        event.remove(database.engine, "before_cursor_execute", observe_sql)

    assert newer["status"] == "confirmed"
    assert newer["version"] == starting["version"] + 3
    assert all(gate["ready"] and not gate["blockers"] for gate in (steady_a, held, steady_b))
    returned = [gate["version"] for gate in (steady_a, held, steady_b)]
    expected = [
        (starting["version"], starting["revision_id"]),
        (starting["version"], starting["revision_id"]),
        (newer["version"], newer["revision_id"]),
    ]
    record_property("completion_gate_snapshot", json.dumps({"versions": returned, "reads": rows}))
    assert [row["selected"] for row in rows] == [[item] for item in expected]
    assert [row["assembled"] for row in rows] == [[item] for item in expected]
    assert [row["writes"] for row in rows] == [0, 0, 0]
    assert returned == [version for version, _ in expected]
    assert [row["document_reads"] for row in rows] == [1, 1, 1]
