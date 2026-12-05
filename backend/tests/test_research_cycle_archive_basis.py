"""The cycle and method proposal need archive facts, not the archive UI projection."""

from contextlib import closing
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, insert
from test_research_cycle_composition import _cycle_basis, _method_request, _versions
from test_research_document_completion_evidence import _key

from qunxue_api.adapters.sqlite.research_material_model import ResearchMaterialRow
from qunxue_api.modules.research_materials import LiteratureEntry

_PROFILE = "research_material_archive_profiles"
_BATCH = "research_material_batches"
_COLLECTION = "research_material_collections"
_LITERATURE = "research_literature_entries"
_CASE = "research_cases"
_RELATION = "research_material_relations"
_PUBLIC_ARCHIVE_TABLES = [_PROFILE, _BATCH, _COLLECTION, _LITERATURE, _CASE, _RELATION]
_CYCLE_ARCHIVE_TABLES = [_PROFILE, _BATCH, _CASE]


@dataclass
class _Trace:
    archive_tables: list[str] = field(default_factory=list)
    material_bounds: list[tuple[int, int]] = field(default_factory=list)
    duplicate_checks: int = 0


def test_mounted_cycle_and_method_use_only_the_archive_basis(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    task, method_payload = _method_request(client)
    owner = client.get("/api/session").json()["user"]["user_id"]
    archive_url = f"{task}/material-archive"
    engine = client.app.state.database.engine
    kept_material = _seed_cap_boundary(engine, user_id=owner, task_id=task.rsplit("/", 1)[1])
    _seed_archive(client, archive_url, kept_material=kept_material)
    assert _versions(client, task) == []

    active: ContextVar[_Trace | None] = ContextVar("archive_basis_observation", default=None)
    traces: list[_Trace] = []

    async def observed(scope, receive, send):
        trace = _Trace()
        token = active.set(trace)
        try:
            await client.app(scope, receive, send)
        finally:
            active.reset(token)
            traces.append(trace)

    def observe_sql(_conn, _cursor, statement, parameters, _context, _many):
        trace = active.get()
        if trace is None:
            return
        query = " ".join(statement.lower().split())
        if not query.startswith("select "):
            return
        for table in _PUBLIC_ARCHIVE_TABLES:
            if f" from {table} where " in query:
                trace.archive_tables.append(table)
        if (
            " from research_materials where " in query
            and " order by research_materials.created_at desc" in query
        ):
            trace.material_bounds.append(parameters[-2:])

    compare = LiteratureEntry.duplicate_reasons

    def observe_comparison(entry, candidate):
        trace = active.get()
        if trace is not None:
            trace.duplicate_checks += 1
        return compare(entry, candidate)

    event.listen(engine, "before_cursor_execute", observe_sql)
    try:
        with (
            monkeypatch.context() as patch,
            closing(TestClient(observed, cookies=client.cookies)) as reader,
        ):
            patch.setattr(LiteratureEntry, "duplicate_reasons", observe_comparison)
            archive_before = reader.get(archive_url)
            cycle = reader.get(f"{task}/research-cycle")
            plan = reader.post(
                f"{task}/method-plans", headers=_key("same-archive-basis"), json=method_payload,
            )
            cycle_again = reader.get(f"{task}/research-cycle")
            archive_after = reader.get(archive_url)
    finally:
        event.remove(engine, "before_cursor_execute", observe_sql)

    assert archive_before.status_code == archive_after.status_code == 200
    assert archive_before.content == archive_after.content
    assert len(archive_before.json()["duplicate_hints"]) == 1
    assert archive_before.json()["duplicate_hints"][0]["reasons"] == ["same_doi"]
    assert traces[0] == traces[4] == _Trace(_PUBLIC_ARCHIVE_TABLES, [(500, 0)], 28)

    assert cycle.status_code == cycle_again.status_code == 200
    assert cycle.content == cycle_again.content
    assert plan.status_code == 201, plan.text
    payload = cycle.json()
    assert _cycle_basis(plan.json()) == payload["content_hash"]
    assert _versions(client, task) == [payload]
    facts = payload["project_facts"]
    assert facts["material_count"] == 500
    assert facts["material_kinds"] == [["field_note", 499], ["interview_transcript", 1]]
    assert facts["case_material_coverage"] == [["合成案例", 1]]
    assert facts["sampling_batches"] == ["合成取样批次"]
    assert facts["consent_scopes"] == [["project_only", 1]]
    assert facts["pending_deidentification_count"] == 1
    assert any(item["guideline"] == "COREQ" for item in payload["reporting_hints"])
    assert traces[1:4] == [_Trace(_CYCLE_ARCHIVE_TABLES, [(500, 0)], 0)] * 3


def _seed_cap_boundary(engine, *, user_id: str, task_id: str) -> str:
    # Material metadata only. The cycle uses the bounded list, not source blobs.
    # The earliest in-scope rows are sorted out after excluding the newest deletion.
    first = datetime(2026, 10, 1, tzinfo=UTC)
    rows = [
        {
            "material_id": f"7da42da0-1bd8-4000-8000-{index:012d}",
            "user_id": user_id,
            "task_id": task_id,
            "idempotency_key": f"archive-basis-seed-{index}",
            "original_filename": f"seed-{index}.txt",
            "display_name": f"seed-{index}",
            "media_type": "text/plain",
            "material_format": "txt",
            "material_kind": "interview_transcript" if index in (0, 1, 501) else "field_note",
            "size_bytes": 1,
            "content_hash": "0" * 64,
            "status": "deleted" if index == 501 else "ready",
            "processing_policy_version": "test",
            "created_at": first + timedelta(seconds=index),
            "updated_at": first + timedelta(seconds=index),
        }
        for index in range(502)
    ]
    with engine.begin() as connection:
        connection.execute(insert(ResearchMaterialRow.__table__), rows)
    return rows[1]["material_id"]


def _seed_archive(client: TestClient, url: str, *, kept_material: str) -> None:
    for number in range(8):
        result = client.post(
            f"{url}/literature",
            headers=_key(f"literature-{number}"),
            json={
                "item_type": "article-journal",
                "title": f"Sample literature {number}",
                "doi": f"10.1234/archive-test-{0 if number == 1 else number}",
                "csl_data": {},
                "attachment_material_ids": [],
                "collection_ids": [],
            },
        )
        assert result.status_code == 201, result.text

    batch = client.post(f"{url}/batches", headers=_key("seed-batch"), json={"name": "合成取样批次"})
    assert batch.status_code == 201, batch.text
    case = client.post(
        f"{url}/cases", headers=_key("seed-case"),
        json={"name": "合成案例", "attributes": {}, "material_ids": [kept_material]},
    )
    assert case.status_code == 201, case.text
    profile = client.patch(
        f"{url}/materials/{kept_material}",
        headers=_key("seed-profile"),
        json={
            "research_role": "empirical_material",
            "specific_type": "interview_transcript",
            "stage": "collection",
            "batch_id": batch.json()["batch_id"],
            "tags": [],
            "collection_ids": [],
            "sensitivity": "sensitive",
            "consent_scope": "project_only",
            "deidentification_status": "pending",
            "model_processing_scope": "local_only",
        },
    )
    assert profile.status_code == 200, profile.text
