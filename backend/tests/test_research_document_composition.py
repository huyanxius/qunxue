"""Behavior gate for the request-local native document composition family."""

import sqlite3
from contextlib import ExitStack, closing
from pathlib import Path
from threading import Event
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, text
from test_research_analysis_api import _annotation, _authenticate, _material
from test_research_document_revision_race import _draft_document, _save_body

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_document_mutation import (
    ResearchDocumentMutationReceipt,
    SqliteResearchDocumentMutationRepository,
)
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings


def _copy_database(source: Path, destination: Path) -> Database:
    with (
        closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as reader,
        closing(sqlite3.connect(destination)) as writer,
    ):
        reader.backup(writer)
    return Database(f"sqlite:///{destination}")


def _start_client(stack: ExitStack, database: Database, cookies: dict[str, str]) -> TestClient:
    statements: list[tuple[str, str]] = []
    checkouts: list[None] = []
    retention_started = Event()

    def observe(_conn, _cursor, statement, _params, _context, _many) -> None:
        command = statement.lstrip().split()[0].upper()
        if command in {"INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "REPLACE", "ALTER"}:
            statements.append((command, statement))
        if command == "DELETE" and "personal_data_exports" in statement:
            retention_started.set()

    def checkout(_connection, _record, _proxy) -> None:
        checkouts.append(None)

    stack.callback(database.engine.dispose)
    event.listen(database.engine, "checkout", checkout)
    event.listen(database.engine, "before_cursor_execute", observe)
    stack.callback(event.remove, database.engine, "checkout", checkout)
    stack.callback(event.remove, database.engine, "before_cursor_execute", observe)
    app = create_app(
        settings=Settings(
            _env_file=None,
            database_url=str(database.engine.url),
            runtime_mode="mock",
            model_base_url=None,
            model_api_key=None,
            model_name=None,
            model_extra_headers={},
            model_sft_resource_id=None,
        ),
        database=database,
        require_email_verification=False,
    )
    assert not checkouts and not statements
    local = stack.enter_context(TestClient(app, cookies=cookies, raise_server_exceptions=False))
    assert retention_started.wait(timeout=5)
    assert [command for command, _ in statements] == ["DELETE"]
    assert "personal_data_exports" in statements[0][1]
    return local


def _read(local: TestClient, path: str):
    response = local.get(path)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"]
    return response


def _history_and_receipt(
    local: TestClient, document_id: str, key: str
) -> tuple[list[int], list[tuple[str, int]]]:
    database: Database = local.app.state.database
    with database.engine.connect() as connection:
        versions = (
            connection.execute(
                text(
                    "SELECT version FROM research_document_versions "
                    "WHERE document_id=:doc ORDER BY version"
                ),
                {"doc": document_id},
            )
            .scalars()
            .all()
        )
        receipts = (
            connection.execute(
                text(
                    "SELECT status,result_version FROM research_document_mutation_requests "
                    "WHERE idempotency_key=:key"
                ),
                {"key": key},
            )
            .tuples()
            .all()
        )
    return list(versions), list(receipts)


def test_document_composition_keeps_owners_and_rollback_in_the_request_scope(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _authenticate(client)
    initial = _draft_document(client)
    task_id, document_id = initial["task_id"], initial["document_id"]
    material, segment = _material(client, task_id, filename="装配用合成访谈.txt")
    annotation_id = _annotation(client, task_id, material, segment)["annotation_id"]
    code = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "label": "合成照护职责",
            "definition": "记录合成访谈里的照护职责分工。",
            "rationale": "访谈片段已由合成项目所有者核对。",
            "annotation_ids": [annotation_id],
        },
    )
    assert code.status_code == 201, code.text

    source = client.app.state.database.engine.url.database
    assert source
    doc_path = f"/api/research-documents/{document_id}"
    cookies = dict(client.cookies)
    key = "composition-shared-request-key"
    with ExitStack() as stack:
        a = _start_client(stack, _copy_database(Path(source), tmp_path / "a.sqlite"), cookies)
        b = _start_client(stack, _copy_database(Path(source), tmp_path / "b.sqlite"), cookies)
        # Accounts, sessions, task IDs and document IDs all match across both files.
        # A wrong app capture can still return 200, but it cannot pass the content assertions.
        expected = {}
        for label, local in (("甲", a), ("乙", b)):
            assert _read(local, doc_path).json() == initial
            body = _save_body(initial, f"只有{label}应用保存的合成正文。")
            saved = local.patch(doc_path, json=body, headers={"Idempotency-Key": key})
            assert saved.status_code == 200, saved.text
            expected[label] = saved
            assert saved.json()["version"] == 2
            handoff = saved.json()["research_analysis"]
            assert handoff is not None, "production save must pin the accepted analysis"
            assert {item["annotation_id"] for item in handoff["annotations"]} == {annotation_id}
            same_request = local.patch(doc_path, json=body, headers={"Idempotency-Key": key})
            assert same_request.status_code == 200, same_request.text
            assert same_request.content == saved.content

        assert _read(a, doc_path).content == expected["甲"].content
        assert _read(b, doc_path).content == expected["乙"].content
        assert _read(a, doc_path).content != _read(b, doc_path).content

        # Fail after the version and idempotency receipt are visible together in
        # the real write session. No fixture replaces the transaction or its owner.
        before = expected["甲"].json()
        body = _save_body(before, "失败后仅在明确重试时保留的合成正文。")
        retry_key = "composition-request-rollback"
        observed: list[int] = []
        complete = SqliteResearchDocumentMutationRepository.complete

        def fail_after_writes(
            repository: SqliteResearchDocumentMutationRepository,
            *,
            request_id: UUID,
            result_id: UUID,
            result_version: int,
        ) -> ResearchDocumentMutationReceipt:
            receipt = complete(
                repository,
                request_id=request_id,
                result_id=result_id,
                result_version=result_version,
            )
            assert receipt.status == "completed"
            observed.append(
                repository._session.execute(
                    text(
                        "SELECT version FROM research_document_versions "
                        "WHERE document_id=:doc AND version=:version"
                    ),
                    {"doc": document_id, "version": result_version},
                ).scalar_one()
            )
            raise RuntimeError("synthetic fault after document and receipt are written")

        with monkeypatch.context() as fault:
            fault.setattr(SqliteResearchDocumentMutationRepository, "complete", fail_after_writes)
            failed = a.patch(doc_path, json=body, headers={"Idempotency-Key": retry_key})
        assert failed.status_code == 500
        assert observed == [3]
        assert _history_and_receipt(a, document_id, retry_key) == ([1, 2], [])
        assert _read(a, doc_path).content == expected["甲"].content
        assert _read(b, doc_path).content == expected["乙"].content

        retried = a.patch(doc_path, json=body, headers={"Idempotency-Key": retry_key})
        assert retried.status_code == 200, retried.text
        assert retried.content == _read(a, doc_path).content
        assert _history_and_receipt(a, document_id, retry_key) == ([1, 2, 3], [("completed", 3)])
        assert _read(b, doc_path).content == expected["乙"].content
