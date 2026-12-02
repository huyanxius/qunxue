"""A successful project archive never silently omits the tail of its material list."""

import hashlib
from datetime import UTC, datetime, timedelta
from io import BytesIO
from uuid import UUID, uuid4
from zipfile import ZipFile

from fastapi.testclient import TestClient
from sqlalchemy import event
from test_research_project_exchange_api import _create_existing_research, _register, _upload_text

from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_project_audit import SqliteResearchProjectAuditRepository
from qunxue_api.modules.research_exchange import (
    ResearchExchangeDirection,
    import_qdpx,
    open_research_project_archive,
    validate_qdpx,
)
from qunxue_api.modules.research_materials import MaterialKind

FIXED = datetime(2026, 11, 21, tzinfo=UTC)


def _export(client, task, key=None):
    return client.post(
        f"/api/research-tasks/{task}/exchange/archive",
        headers={"Idempotency-Key": key or str(uuid4())},
    )


def _make_material(repo, *, user, task, n, now=FIXED):
    data = f"合成归档源 {n}: 每份正文都不同。".encode()
    item = repo.create(
        user_id=user,
        task_id=task,
        idempotency_key=f"archive-fixture-item-{n}",
        filename=f"访谈{n}.txt",
        media_type="text/plain",
        material_kind=MaterialKind.INTERVIEW_TRANSCRIPT,
        content=data,
        now=now,
    )
    return item.material_id, data


def _expect_complete(response, ordered_ids, originals):
    assert response.status_code == 200, response.text[:1000]
    assert response.headers["content-type"] == "application/zip"
    assert (
        response.headers["x-qunxue-artifact-sha256"] == hashlib.sha256(response.content).hexdigest()
    )
    assert response.headers["x-qunxue-exchange-blocking-loss-count"] == "0"
    opened = open_research_project_archive(response.content)
    assert opened.valid and validate_qdpx(opened.qdpx).valid
    assert [
        record["material_id"] for record in opened.recovery_manifest["materials"]["records"]
    ] == [str(i) for i in ordered_ids]
    assert {source.source_id for source in import_qdpx(opened.qdpx).project.sources} == set(
        originals
    )
    with ZipFile(BytesIO(response.content)) as zipped:
        actual = {
            UUID(name.split("/")[2]): zipped.read(name)
            for name in zipped.namelist()
            if name.startswith("data/materials/") and name.endswith("/original")
        }
    assert actual == originals


def test_complete_project_archive_boundary(plain_client: TestClient) -> None:
    client = plain_client
    user = UUID(_register(client)["user"]["user_id"])
    task = UUID(_create_existing_research(client)["task_id"])
    other_task = UUID(_create_existing_research(client)["task_id"])
    database = client.app.state.database
    # There is already an original on a different task owned by this account.
    _upload_text(client, str(other_task))
    _expect_complete(_export(client, task, "empty-snapshot"), [], {})
    uploaded = _upload_text(client, str(task))
    uploaded_id = UUID(uploaded["material_id"])
    originals = {uploaded_id: "受访者说，照护不只发生在家庭内部。".encode()}
    _expect_complete(_export(client, task, "single-source"), [uploaded_id], originals)

    with database.session() as session:
        repo = SqliteResearchMaterialRepository(session)
        for i in range(499):
            identity, data = _make_material(repo, user=user, task=task, n=i)
            originals[identity] = data
    full_key = "complete-exactly-500"
    before = _export(client, task, full_key)
    expected_order = [uploaded_id, *sorted(originals.keys() - {uploaded_id}, reverse=True)]
    _expect_complete(before, expected_order, originals)
    assert _export(client, task, full_key).status_code == 409

    with database.session() as session:
        repo = SqliteResearchMaterialRepository(session)
        tail, data = _make_material(
            repo, user=user, task=task, n="older-tail", now=FIXED - timedelta(days=1)
        )
        assert repo.get_original(tail, user_id=user, task_id=task) == data

    audit_url = f"/api/research-tasks/{task}/exchange/audit"
    prior = client.get(audit_url)
    assert prior.status_code == 200 and len(prior.json()["items"]) == 3
    assert all(x["event_type"] == "project.exported" for x in prior.json()["items"])
    assert _export(client, task, full_key).status_code == 409

    def expect_refused(key):
        pages = []
        raw_reads = []
        connections = []

        def observe(connection, _cursor, statement, parameters, _context, _many):
            sql = " ".join(statement.split())
            if sql.startswith("SELECT") and "FROM research_materials" in sql and " LIMIT " in sql:
                driver = connection.connection.driver_connection
                assert driver.in_transaction
                pages.append(tuple(parameters[-2:]))
                connections.append(id(driver))
            if sql.startswith("SELECT") and any(
                name in sql
                for name in (
                    "research_material_blobs",
                    "research_material_parse_versions",
                    "research_material_blocks",
                )
            ):
                raw_reads.append(sql)

        event.listen(database.engine, "before_cursor_execute", observe)
        try:
            refused = _export(client, task, key)
        finally:
            event.remove(database.engine, "before_cursor_execute", observe)
        assert refused.status_code == 422, "Oversized project requests must not download a ZIP"
        assert refused.headers["content-type"] == "application/json"
        assert "content-disposition" not in refused.headers
        assert "x-qunxue-artifact-sha256" not in refused.headers
        assert "x-qunxue-exchange-id" not in refused.headers
        public = refused.json()["error"]
        assert public["code"] == "validation_error"
        assert public["trace_id"] == refused.headers["x-request-id"]
        assert "500 条（含已删除记录）" in public["message"]
        assert "没有生成下载文件" in public["message"]
        assert pages == [(500, 0), (1, 500)]
        assert len(set(connections)) == 1
        assert not raw_reads
        assert client.get(audit_url).json() == prior.json()
        with database.session() as session:
            audit = SqliteResearchProjectAuditRepository(session)
            failure = audit.get_exchange_by_idempotency(
                user_id=user,
                task_id=task,
                direction=ResearchExchangeDirection.EXPORT,
                idempotency_key=key,
            )
            assert failure is not None and failure.status.value == "failed"
            assert failure.artifact_sha256 is None and failure.error_code == "archive_export_failed"
            completed = audit.get_exchange_by_idempotency(
                user_id=user,
                task_id=task,
                direction=ResearchExchangeDirection.EXPORT,
                idempotency_key=full_key,
            )
            assert completed is not None and completed.status.value == "completed"
            assert completed.artifact_sha256 == before.headers["x-qunxue-artifact-sha256"]
        assert _export(client, task, key).status_code == 409

    expect_refused("501-small-originals")
    with database.session() as session:
        repo = SqliteResearchMaterialRepository(session)
        assert (
            repo.delete(tail, user_id=user, task_id=task, idempotency_key="delete-tail", now=FIXED)
            is not None
        )
        assert repo.get_original(tail, user_id=user, task_id=task) is None
    expect_refused("500-originals-plus-deleted-record")

    with TestClient(client.app) as other:
        _register(other)
        assert _export(other, task).status_code == 404
