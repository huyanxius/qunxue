"""The same archive digest must keep the same owner, loss report and audit evidence."""

import json
from copy import deepcopy
from dataclasses import asdict, replace
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from typing import cast
from uuid import UUID, uuid4
from zipfile import ZipFile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event as sql_event
from sqlalchemy import update
from test_qdpx_exchange import FIXTURE
from test_research_project_audit import _migrated_database
from test_research_project_exchange_api import _create_existing_research, _register, _upload_text

from qunxue_api.adapters.sqlite.research_project_audit import SqliteResearchProjectAuditRepository
from qunxue_api.adapters.sqlite.research_project_audit_model import (
    ResearchProjectAuditEventRow,
    ResearchProjectExchangeRunRow,
)
from qunxue_api.api.contracts.research_exchange import ResearchAuditEventResponse
from qunxue_api.modules.research_exchange import (
    AuditActorType,
    QdpxCase,
    ResearchAuditEvent,
    ResearchAuditEventType,
    ResearchExchangeDirection,
    ResearchExchangeRun,
    export_qdpx,
    import_qdpx,
    open_research_project_archive,
    validate_qdpx,
)
from qunxue_api.modules.research_exchange.model import QdpxScalar

_NOW = datetime(2026, 9, 1, tzinfo=UTC)


def _event(payload, *, user_id, task_id):
    return ResearchAuditEvent.create(
        user_id=user_id,
        task_id=task_id,
        event_type=ResearchAuditEventType.ANALYSIS_CONFIRMED,
        object_type="code",
        object_id="17",
        actor_type=AuditActorType.USER,
        payload=payload,
        occurred_at=_NOW,
    )


def _start(*, user_id: UUID, task_id: UUID) -> ResearchExchangeRun:
    return ResearchExchangeRun.start(
        user_id=user_id,
        task_id=task_id,
        direction=ResearchExchangeDirection.EXPORT,
        idempotency_key="archive-key",
        format="BagIt",
        format_version="1",
        now=_NOW,
    )


def test_input_consumers_replace_and_public_serialization_never_share_json() -> None:
    scope = {"user_id": uuid4(), "task_id": uuid4()}
    pending = _start(**scope)
    assert pending.loss_report is None
    assert pending.fail(error_code="parse", now=_NOW).loss_report is None
    for depth in range(8):
        shared = {"标签": ["甲", None, 1, False, "乙"]}
        nested = shared
        for _ in range(depth):
            nested = {"group": [nested]}
        source = {"losses": [nested], "also": shared}
        expected = deepcopy(source)
        event = _event(source, **scope)
        run = pending.complete(artifact_sha256="a" * 64, loss_report=source, now=_NOW)

        shared["标签"].clear()
        source["losses"].clear()
        views = (
            event.payload,
            run.loss_report,
            asdict(event)["payload"],
            asdict(run)["loss_report"],
            replace(event).payload,
            replace(run).loss_report,
            ResearchAuditEventResponse.from_domain(event).payload,
        )
        for view in views:
            assert view == expected
            assert isinstance(view, dict)
            other, losses = view["also"], view["losses"]
            assert isinstance(other, dict) and isinstance(losses, list)
            other["标签"].reverse()
            losses.clear()
        assert event.payload == run.loss_report == expected
        assert event == replace(event) and run == replace(run)
        assert run.artifact_sha256 == "a" * 64
        assert replace(run, loss_report={}).loss_report == {}
        assert replace(run, loss_report=None).loss_report is None


def test_preview_case_and_source_attributes_keep_the_same_reexport_bytes() -> None:
    project = import_qdpx(FIXTURE.read_bytes()).project
    original = export_qdpx(project)
    assert validate_qdpx(original.payload).valid
    case = project.cases[0]
    case.attributes["访谈轮次"] = 8
    assert case.attributes == {"社区": "青禾里", "访谈轮次": 1}
    assert export_qdpx(project).payload == original.payload

    source: dict[str, QdpxScalar] = {"访谈轮次": 2, "回访": False, "比例": 0.5, "备注": None}
    additional = QdpxCase(case_id=uuid4(), name="另一位受访者", attributes=source)
    empty = QdpxCase(case_id=uuid4(), name="空白案例")
    sparse = replace(project, cases=(case, additional, empty))
    expected = export_qdpx(sparse)
    assert validate_qdpx(expected.payload).valid
    source.clear()
    empty.attributes["新字段"] = "外部修改"
    replace(additional).attributes.clear()
    asdict(additional)["attributes"].clear()
    assert additional.attributes == {"访谈轮次": 2, "回访": False, "比例": 0.5, "备注": None}
    assert empty.attributes == {}
    assert export_qdpx(sparse) == expected
    decoded = import_qdpx(expected.payload).project.cases
    assert decoded[0].attributes == case.attributes
    assert decoded[1].attributes["回访"] is False
    assert decoded[1].attributes["比例"] == 0.5
    assert decoded[2].attributes == {}


def test_sqlite_reads_and_resaves_cannot_reassign_receipts(tmp_path, monkeypatch) -> None:
    scope = {"user_id": uuid4(), "task_id": uuid4()}
    db = _migrated_database(tmp_path, monkeypatch)
    value: dict[str, object] = {"losses": [{"reason": "已核对", "extra": [True, 1]}]}
    pending = _start(**scope)
    event = _event(value, **scope)
    done = pending.complete(artifact_sha256="b" * 64, loss_report=value, now=_NOW)
    try:
        with db.session() as session:
            repo = SqliteResearchProjectAuditRepository(session)
            repo.append_event(event)
            repo.save_exchange(pending)
        with db.session() as stale:
            before = stale.get(ResearchProjectExchangeRunRow, str(done.exchange_id))
            assert before is not None and before.artifact_sha256 is None
            with db.session() as writer:
                SqliteResearchProjectAuditRepository(writer).save_exchange(done)
            with pytest.raises(ValueError, match="cannot be replaced"):
                SqliteResearchProjectAuditRepository(stale).save_exchange(
                    replace(done, loss_report={"losses": []})
                )
            assert before.artifact_sha256 == done.artifact_sha256
        with db.session() as session:
            repo = SqliteResearchProjectAuditRepository(session)
            # Keep both ORM rows live to detect aliasing through the identity map.
            row = session.get(ResearchProjectExchangeRunRow, str(done.exchange_id))
            audit = session.get(ResearchProjectAuditEventRow, str(event.event_id))
            read = repo.get_exchange(exchange_id=done.exchange_id, **scope)
            assert read is not None and read == done
            assert row is not None and audit is not None
            assert read.loss_report is not None
            borrowed = read.loss_report["losses"]
            items = repo.list_events(**scope)[0].payload["losses"]
            assert isinstance(borrowed, list) and isinstance(items, list)
            borrowed.clear()
            items[0]["extra"].append("changed")
            assert row.loss_report == audit.payload == value
            updates = []

            def capture_update(connection, cursor, sql, params, context, many):
                if sql.lower().startswith("update "):
                    updates.append(sql)

            sql_event.listen(db.engine, "before_cursor_execute", capture_update)
            assert repo.save_exchange(read) == done
            assert not updates
            for incoming in (
                replace(done, user_id=uuid4()),
                replace(done, task_id=uuid4()),
                replace(done, direction=ResearchExchangeDirection.IMPORT),
                replace(done, idempotency_key="other"),
                replace(done, format="other"),
                replace(done, format_version="other"),
                replace(done, created_at=_NOW.replace(year=2025)),
                replace(done, artifact_sha256="c" * 64),
                replace(done, loss_report={}),
                replace(done, loss_report={"losses": [{"reason": "已核对", "extra": [1, 1]}]}),
                pending,
            ):
                with pytest.raises(ValueError, match="cannot be"):
                    repo.save_exchange(incoming)
                assert not session.dirty
        with db.session() as session:
            repo = SqliteResearchProjectAuditRepository(session)
            assert (
                repo.get_exchange_by_idempotency(
                    **scope, direction=done.direction, idempotency_key=done.idempotency_key
                )
                == done
            )
            assert repo.list_events(**scope) == (event,)
            assert (
                repo.get_exchange(
                    exchange_id=done.exchange_id, user_id=uuid4(), task_id=done.task_id
                )
                is None
            )
    finally:
        db.engine.dispose()


def test_export_manifest_report_audit_and_http_digest_describe_one_snapshot(
    client: TestClient,
) -> None:
    user = _register(client)["user"]
    assert isinstance(user, dict)
    user_id = UUID(str(user["user_id"]))
    task_id = UUID(str(_create_existing_research(client)["task_id"]))
    _upload_text(client, str(task_id))
    base = f"/api/research-tasks/{task_id}/exchange"
    key = {"Idempotency-Key": str(uuid4())}
    reply = client.post(base + "/archive", headers=key)
    assert reply.status_code == 200
    digest = sha256(reply.content).hexdigest()
    assert digest == reply.headers["x-qunxue-artifact-sha256"]
    with ZipFile(BytesIO(reply.content)) as archive:
        for line in archive.read("manifest-sha256.txt").decode().splitlines():
            checksum, name = line.split("  ", 1)
            assert sha256(archive.read(name)).hexdigest() == checksum
        manifest = json.loads(archive.read("data/project.json"))
        events = tuple(map(json.loads, archive.read("data/audit/events.ndjson").splitlines()))
        loss = json.loads(archive.read("data/reports/exchange-loss.json"))

    snapshot = open_research_project_archive(reply.content)
    assert snapshot.valid and validate_qdpx(snapshot.qdpx).valid
    assert snapshot.recovery_manifest == manifest and snapshot.audit_events == events
    materials = snapshot.recovery_manifest["materials"]
    payload = snapshot.audit_events[-1]["payload"]
    assert isinstance(materials, dict) and isinstance(payload, dict)
    materials["records"].clear()
    payload["loss_count"] = -1
    assert snapshot.recovery_manifest == manifest
    assert snapshot.audit_events == events
    assert isinstance(snapshot.audit_events, tuple)
    assert replace(snapshot).audit_events == events
    assert snapshot.valid and sha256(reply.content).hexdigest() == digest

    with cast(FastAPI, client.app).state.database.session() as session:
        row = SqliteResearchProjectAuditRepository(session).get_exchange(
            exchange_id=UUID(reply.headers["x-qunxue-exchange-id"]),
            user_id=user_id,
            task_id=task_id,
        )
        assert row is not None and row.artifact_sha256 == digest
        assert row.loss_report == loss
    audit = client.get(base + "/audit").json()["items"]
    assert audit[-1]["payload"] == events[-1]["payload"]
    assert client.post(base + "/archive", headers=key).status_code == 409
    assert client.get(base + "/audit").json()["items"] == audit


@pytest.mark.parametrize(
    "winner", ("same-hash", "other-hash", "other-user", "other-task", "failed")
)
def test_a_writer_cannot_replace_a_result_or_scope_between_select_and_update(
    tmp_path,
    monkeypatch,
    winner: str,
) -> None:
    db = _migrated_database(tmp_path, monkeypatch)
    scope = {"user_id": uuid4(), "task_id": uuid4()}
    pending = _start(**scope)
    late = pending.complete(artifact_sha256="a" * 64, loss_report={"losses": ["late"]}, now=_NOW)
    first = pending.complete(
        artifact_sha256=("b" if winner == "other-hash" else "a") * 64,
        loss_report={"losses": ["first"]},
        now=_NOW,
    )
    crossed = False

    def finish_before_update(connection, cursor, sql, params, context, many):
        nonlocal crossed
        if crossed or not sql.lower().startswith("update research_project_exchange_runs"):
            return
        crossed = True
        with db.session() as other:
            if winner in ("same-hash", "other-hash"):
                SqliteResearchProjectAuditRepository(other).save_exchange(first)
            elif winner == "failed":
                SqliteResearchProjectAuditRepository(other).save_exchange(
                    pending.fail(error_code="cancelled", now=_NOW)
                )
            else:
                # Emulate a legacy writer changing only the owner, not the pending
                # digest. A predicate on the previous digest alone would still pass.
                field = "user_id" if winner == "other-user" else "task_id"
                scope[field] = uuid4()
                other.execute(
                    update(ResearchProjectExchangeRunRow)
                    .filter_by(exchange_id=str(pending.exchange_id))
                    .values(**{field: str(scope[field])})
                )

    try:
        with db.session() as session:
            SqliteResearchProjectAuditRepository(session).save_exchange(pending)
        sql_event.listen(db.engine, "before_cursor_execute", finish_before_update)
        with pytest.raises(ValueError, match="concurrent"), db.session() as session:
            SqliteResearchProjectAuditRepository(session).save_exchange(late)
        assert crossed
        with db.session() as session:
            current = SqliteResearchProjectAuditRepository(session).get_exchange(
                exchange_id=pending.exchange_id, **scope
            )
            if winner in ("same-hash", "other-hash"):
                assert current == first
            elif winner == "failed":
                assert current == pending.fail(error_code="cancelled", now=_NOW)
            else:
                assert current == replace(pending, **scope)
    finally:
        db.engine.dispose()
