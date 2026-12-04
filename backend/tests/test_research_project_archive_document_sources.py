"""Auth, immutable history, and bounded public-source reads for project archives."""

import json
from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from test_research_analysis_api import _annotation, _authenticate, _material, _task
from test_research_analysis_handoff_source_reads import QUOTE, _seed_scale_annotations
from test_research_document_agent_tools import framework_section_payloads
from test_research_document_revision_race import _draft_document

from qunxue_api.application.research_documents import ResearchDocumentApplication
from qunxue_api.modules.research_exchange import (
    import_qdpx,
    open_research_project_archive,
    validate_qdpx,
)


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _archive(client: TestClient, project: str):
    response = client.post(f"{project}/exchange/archive", headers=_key())
    assert response.status_code == 200, response.text
    assert response.headers["x-qunxue-artifact-sha256"] == sha256(response.content).hexdigest()
    return response


def _archive_document(payload: bytes, document: dict):
    archive = open_research_project_archive(payload)
    assert archive.valid, archive.errors
    qdpx = validate_qdpx(archive.qdpx)
    assert qdpx.valid, qdpx.errors
    sources = {
        str(source.source_id): source for source in import_qdpx(archive.qdpx).project.sources
    }
    manifest_docs = archive.recovery_manifest["extensions"]["research_documents"]
    stem = f"data/documents/{document['document_id']}/v{document['version']}"
    with ZipFile(BytesIO(payload)) as bag:
        assert sorted(name for name in bag.namelist() if name.startswith("data/documents/")) == [
            stem + ".json", stem + ".md",
        ]
        artifact = json.loads(bag.read(stem + ".json"))
        markdown = bag.read(stem + ".md")
    assert manifest_docs == [artifact]
    return (manifest_docs[0], artifact), markdown, sources


def _persisted_document_versions(client: TestClient, document_id: str) -> bytes:
    # Read SQLite's stored scalars (including the raw JSON columns).
    with client.app.state.database.engine.connect() as db:
        rows = db.exec_driver_sql(
            "SELECT * FROM research_document_versions WHERE document_id = ? ORDER BY version",
            (document_id,),
        )
        return json.dumps([dict(row) for row in rows.mappings()], sort_keys=True).encode()


def test_archive_document_json_matches_the_owner_view_without_rewriting_history(
    client: TestClient, tmp_path: Path,
) -> None:
    _authenticate(client)
    draft = _draft_document(client)
    task_id = draft["task_id"]
    project = f"/api/research-tasks/{task_id}"
    doc_url = f"/api/research-documents/{draft['document_id']}"
    material_a, segment_a = _material(client, task_id, filename="合成甲.txt")
    material_b, segment_b = _material(client, task_id, filename="合成乙.txt")
    a_id, b_id = (item["material_id"] for item in (material_a, material_b))
    note_a, note_b = (
        _annotation(client, task_id, material, segment)["annotation_id"]
        for material, segment in ((material_a, segment_a), (material_b, segment_b))
    )
    accepted = client.post(
        f"{project}/analysis/codes", headers=_key(),
        json={
            "label": "合成照护分工",
            "definition": "区分合成文稿中照护职责的承担者",
            "rationale": "资料已由项目所有者核对",
            "annotation_ids": [note_a, note_b],
        },
    )
    assert accepted.status_code == 201, accepted.text

    sections = [{**section, "status": "evidence_gap"} for section in framework_section_payloads()]
    sections[0].update(
        status="reviewed",
        citation_refs=[{
            "citation_id": "synthetic-archive-ref",
            "kind": "scholarly",
            "source_id": "synthetic-work",
            "source_version": "v1",
            "locator": {"page": 1},
            "state": "verified",
        }],
    )
    saved = client.patch(doc_url, headers=_key(), json={
        "expected_version": draft["version"], "sections": sections, "source": "user_edit",
        "change_summary": "合成验证：保留原稿和正式确认版本",
    })
    assert saved.status_code == 200, saved.text
    confirmed = client.post(
        f"{doc_url}/confirm", headers=_key(), json={"expected_version": saved.json()["version"]},
    )
    assert confirmed.status_code == 200, confirmed.text
    document = confirmed.json()
    assert document["status"] == "confirmed"

    def live_snapshot() -> dict:
        view = client.get(f"{project}/research-documents")
        assert view.status_code == 200, view.text
        [result] = view.json()["items"]
        return result

    old_db_versions = _persisted_document_versions(client, document["document_id"])
    assert len(json.loads(old_db_versions)) >= 3
    old_live = live_snapshot()
    old_handoff = old_live["research_analysis"]
    assert {row["annotation_id"] for row in old_handoff["annotations"]} == {note_a, note_b}
    assert not old_handoff["unavailable_annotation_ids"]
    assert all(row["source_available"] for row in old_handoff["annotations"])
    first = _archive(client, project)
    old_copies, old_markdown, old_sources = _archive_document(first.content, document)
    assert all(copy["analysis_handoff"] == old_handoff for copy in old_copies)
    assert set(old_sources) == {a_id, b_id}
    old_zip = tmp_path / "before-source-deletion.zip"
    old_zip.write_bytes(first.content)

    material_url = f"{project}/materials/{a_id}"
    reparse = client.post(f"{material_url}/reparse", headers=_key())
    assert reparse.status_code == 200 and reparse.json()["parse_id"] != segment_a["parse_id"]
    reparsed, reparsed_markdown, _ = _archive_document(_archive(client, project).content, document)
    assert reparsed == old_copies
    assert live_snapshot() == old_live  # The existing historical anchor remains readable.

    removed = client.delete(material_url, headers=_key())
    assert removed.status_code == 204, removed.text
    after_live = live_snapshot()
    live_handoff = after_live["research_analysis"]
    assert live_handoff["unavailable_annotation_ids"] == [note_a]
    assert live_handoff["content_hash"] == old_handoff["content_hash"]
    before_annotations = {row["annotation_id"]: row for row in old_handoff["annotations"]}
    after_annotations = {row["annotation_id"]: row for row in live_handoff["annotations"]}
    assert after_annotations[note_b] == before_annotations[note_b]
    assert after_annotations[note_a]["source_available"] is False
    assert after_annotations[note_a]["unavailable_reason"] == "source_deleted"
    assert "quote" not in after_annotations[note_a]

    second = _archive(client, project)
    after_copies, after_markdown, after_sources = _archive_document(second.content, document)
    assert after_sources == {b_id: old_sources[b_id]}
    assert after_markdown == reparsed_markdown == old_markdown
    assert _persisted_document_versions(client, document["document_id"]) == old_db_versions
    assert sha256(old_zip.read_bytes()).hexdigest() == first.headers["x-qunxue-artifact-sha256"]
    assert _archive_document(old_zip.read_bytes(), document)[0] == old_copies
    with client.app.state.database.engine.connect() as db:
        old_hash = db.exec_driver_sql(
            "SELECT artifact_sha256 FROM research_project_exchange_runs WHERE exchange_id = ?",
            (first.headers["x-qunxue-exchange-id"],),
        ).scalar_one()
    assert old_hash == first.headers["x-qunxue-artifact-sha256"]
    audit = client.get(f"{project}/exchange/audit")
    assert audit.status_code == 200
    exports = [item for item in audit.json()["items"] if item["event_type"] == "project.exported"]
    assert len(exports) == 3

    with TestClient(client.app) as outsider:
        assert outsider.post(f"{project}/exchange/archive", headers=_key()).status_code == 401
        _authenticate(outsider)
        assert outsider.post(f"{project}/exchange/archive", headers=_key()).status_code == 404
        assert outsider.get(f"{project}/research-documents").status_code == 404

    copies_matching = sum(copy["analysis_handoff"] == live_handoff for copy in after_copies)
    print(
        f"owner live match after deletion: {copies_matching}/2; reparse both unchanged; "
        f"confirmed Markdown SHA256 {sha256(old_markdown).hexdigest()}; "
        f"stored document versions SHA256 {sha256(old_db_versions).hexdigest()}; "
        f"earlier archive SHA256 {old_hash}"
    )
    assert copies_matching == 2
    for before, after in zip(old_copies, after_copies, strict=True):
        assert after == {**before, "analysis_handoff": live_handoff}


@contextmanager
def _capture_archive_sql(client: TestClient):
    statements, transaction_entries, archive_transactions = [], [], []

    def capture(conn, _cursor, statement, _parameters, _context, _many):
        sql = " ".join(statement.lower().split())
        statements.append(sql)
        transaction = conn.get_transaction()
        transaction_entries.append((sql, transaction))
        if sql.startswith("with requested_analysis_anchors"):
            assert conn.connection.driver_connection.in_transaction
        if sql.startswith((
            "with requested_analysis_anchors",
            "insert into research_project_",
            "update research_project_",
        )) or "from research_document_versions" in sql:
            archive_transactions.append(transaction)

    engine = client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", capture)
    try:
        yield statements, transaction_entries, archive_transactions
    finally:
        event.remove(engine, "before_cursor_execute", capture)


def test_archive_reuses_one_owner_document_read_and_bounds_source_query_growth(
    plain_client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = plain_client
    user_id = UUID(_authenticate(client))
    list_for_task = ResearchDocumentApplication.list_for_task
    reads = []

    def observe(application, *, user_id, task):
        reads.append((user_id, str(task.task_id)))
        return list_for_task(application, user_id=user_id, task=task)

    monkeypatch.setattr(ResearchDocumentApplication, "list_for_task", observe)

    observed = {}
    for distinct in (False, True):
        task_id = _task(client)
        project = f"/api/research-tasks/{task_id}"
        size = 400 if distinct else 1
        body = "\n\n".join(f"第 {index} 条合成访谈：{QUOTE}。" for index in range(size))
        material, _ = _material(client, task_id, text=body)
        detail = client.get(f"{project}/materials/{material['material_id']}")
        assert detail.status_code == 200
        segments = detail.json()["segments"]
        assert len(segments) == size
        if not distinct:
            segments *= 400
        for count in (0, 200, 400):
            if count:
                _seed_scale_annotations(client, user_id, task_id, segments[count - 200:count])
            reads.clear()
            with _capture_archive_sql(client) as (statements, entries, transactions):
                exported = _archive(client, project)
            assert reads in ([], [(user_id, task_id)]), reads
            assert transactions and transactions[0] is not None
            assert all(item is transactions[0] for item in transactions), transactions
            archive = open_research_project_archive(exported.content)
            assert archive.valid, archive.errors
            assert len(archive.recovery_manifest["analysis"]["annotations"]) == count
            writes = [
                tuple(sql.split()[:(3 if sql.startswith("insert ") else 2)])
                for sql, tx in entries
                if tx is transactions[0]
                and sql.startswith(("insert ", "update ", "delete ", "replace "))
            ]
            assert writes == [
                ("insert", "into", "research_project_exchange_runs"),
                ("update", "research_project_exchange_runs"),
                ("insert", "into", "research_project_audit_events"),
            ]
            totals = (
                sum(sql.startswith(("select ", "with ")) for sql in statements),
                sum(
                    sql.startswith(("select ", "with ")) and tx is transactions[0]
                    for sql, tx in entries
                ),
                sum(sql.startswith("with requested_analysis_anchors") for sql in statements),
                len(reads),
                len(writes),
            )
            observed[distinct, count] = totals
            print(
                f"distinct={distinct} annotations={count}: "
                f"HTTP SELECTs/transaction SELECTs/batches/public reads/writes {totals}"
            )

    assert [item[2] for item in observed.values()] == [0, 1, 1, 0, 1, 2], observed
    # Authentication and background housekeeping can issue their own queries.
    # Guard the isolated archive transaction instead of incidental HTTP-total noise.
    assert all(
        transaction <= 29 + source_batches and calls == 1
        for _, transaction, source_batches, calls, _ in observed.values()
    ), observed
