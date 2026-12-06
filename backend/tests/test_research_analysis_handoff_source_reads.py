"""Exercise formal analysis source reads through the authenticated document list."""

import re
from dataclasses import replace
from datetime import UTC, datetime
from hashlib import sha256
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event, update
from test_research_analysis_api import _annotation, _authenticate, _material, _task
from test_research_document_latest_list import _seed_theory_plan
from test_research_document_repository import _document

from qunxue_api.adapters.sqlite.research_analysis_model import ResearchAnnotationRow
from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.adapters.sqlite.research_document import SqliteResearchDocumentRepository
from qunxue_api.adapters.sqlite.research_material_model import ResearchMaterialRow
from qunxue_api.application.research_documents import _analysis_handoff_payload
from qunxue_api.modules.research_analysis import (
    AnalysisAnnotation,
    AnalysisAnnotationKind,
    ResearchAnalysisHandoff,
    ResearchAnalysisService,
)
from qunxue_api.modules.research_materials import MaterialLocator

QUOTE = "姐姐承担了大部分照护"
SYNTHETIC_NOW = datetime(2026, 11, 1, tzinfo=UTC)
_SOURCE_TABLES = re.compile(r"\bresearch_material(?:s|_blocks)\b")


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _documents(task_id: str) -> str:
    return f"/api/research-tasks/{task_id}/research-documents"


def _seed_scale_annotations(
    client: TestClient,
    user_id: UUID,
    task_id: str,
    segments: list[dict],
) -> None:
    # Skip hundreds of write requests without mocking the parser, storage, or read path.
    with client.app.state.database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        for segment in segments:
            text = segment["text"]
            start = text.index(QUOTE)
            repository.add_annotation(
                AnalysisAnnotation.create(
                    user_id=user_id,
                    task_id=UUID(task_id),
                    material_id=UUID(segment["material_id"]),
                    parse_id=UUID(segment["parse_id"]),
                    segment_id=segment["segment_id"],
                    segment_content_hash=sha256(text.encode()).hexdigest(),
                    quote=QUOTE,
                    quote_start=start,
                    quote_end=start + len(QUOTE),
                    locator=MaterialLocator.from_dict(segment["locator"]),
                    annotation_kind=AnalysisAnnotationKind.DESCRIPTIVE,
                    note="合成规模测试",
                    now=SYNTHETIC_NOW,
                )
            )


def _recorded_document_read(client: TestClient, task_id: str):
    counts = {"all_selects": 0, "source_selects": 0, "coding_plan_selects": 0, "writes": 0}

    def count(_conn, _cursor, statement, _parameters, _context, _many):
        sql = statement.lstrip().lower()
        if sql.startswith(("select ", "with ")):
            counts["all_selects"] += 1
            counts["source_selects"] += bool(_SOURCE_TABLES.search(sql))
            counts["coding_plan_selects"] += "from research_analysis_coding_plans" in sql
        if sql.startswith(("insert ", "update ", "delete ", "replace ")):
            counts["writes"] += 1

    engine = client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", count)
    try:
        response = client.get(_documents(task_id))
    finally:
        event.remove(engine, "before_cursor_execute", count)
    return response, counts


def test_document_list_bounds_source_reads_for_repeated_and_distinct_anchors(
    plain_client: TestClient,
) -> None:
    user_id = UUID(_authenticate(plain_client))
    observed = {}
    for distinct in (False, True):
        task_id = _task(plain_client)
        sample = "\n\n".join(
            f"第 {index} 条合成访谈：{QUOTE}。" for index in range(400 if distinct else 1)
        )
        material, _ = _material(plain_client, task_id, text=sample)
        detail = plain_client.get(
            f"/api/research-tasks/{task_id}/materials/{material['material_id']}"
        )
        assert detail.status_code == 200
        segments = detail.json()["segments"]
        assert len(segments) == (400 if distinct else 1)
        if not distinct:
            segments *= 400
        for size in (0, 200, 400):
            if size:
                _seed_scale_annotations(plain_client, user_id, task_id, segments[size - 200 : size])
            response, counts = _recorded_document_read(plain_client, task_id)
            assert response.status_code == 200, response.text
            assert response.json() == {"task_id": task_id, "items": []}
            observed[distinct, size] = counts
            print(f"distinct={distinct} annotations={size}: {counts}")

    # One SQL dispatch per batch of up to 200 distinct keys, not per annotation.
    assert [item["source_selects"] for item in observed.values()] == [0, 1, 1, 0, 1, 2], observed
    assert all(item["coding_plan_selects"] == item["writes"] == 0 for item in observed.values())


def test_document_list_preserves_pinned_historical_evidence_and_source_authority(
    plain_client: TestClient,
) -> None:
    client = plain_client
    user_id = UUID(_authenticate(client))
    task_id = _task(client)
    task_uuid = UUID(task_id)
    path = f"/api/research-tasks/{task_id}"
    material, segment = _material(client, task_id)
    labels = ("historical", "different hash", "wrong quote span", "missing segment", "other task")
    annotations = {
        label: _annotation(client, task_id, material, segment, case_label=f"合成 {label}")
        for label in labels
    }
    for label in ("deleted", "not ready"):
        source, block = _material(client, task_id, filename=f"{label}.txt")
        annotations[label] = _annotation(client, task_id, source, block, case_label=f"合成 {label}")

    ids = {label: item["annotation_id"] for label, item in annotations.items()}
    code = client.post(
        f"{path}/analysis/codes",
        headers=_key(),
        json={
            "label": "合成照护分工",
            "definition": "谁承担照护责任",
            "annotation_ids": list(ids.values()),
            "rationale": "用户确认合成访谈记录。",
        },
    )
    assert code.status_code == 201 and code.json()["status"] == "confirmed", code.text
    database = client.app.state.database

    def assert_handoff(unavailable: set[str]) -> ResearchAnalysisHandoff:
        with database.session() as session:
            service = ResearchAnalysisService(SqliteResearchAnalysisRepository(session))
            ordered = service.list_annotations(user_id=user_id, task_id=task_uuid)
            expected = service.formal_handoff(
                user_id=user_id,
                task_id=task_uuid,
                unavailable_annotation_ids=tuple(
                    row.annotation_id for row in ordered if str(row.annotation_id) in unavailable
                ),
            )
        with client.app.state.research_analysis_application_scope() as application:
            actual = application.formal_handoff(user_id=user_id, task_id=task_uuid)
        assert actual == expected
        return actual

    pinned = _analysis_handoff_payload(assert_handoff(set()), expected_task_id=task_uuid)
    assert pinned is not None
    document_id = uuid4()
    with database.session() as session:
        SqliteResearchDocumentRepository(session).add(
            replace(
                _document(),
                task_id=task_uuid,
                document_id=document_id,
                theory_plan_id=_seed_theory_plan(session, task_id),
                analysis_handoff=pinned,
            )
        )
    before = client.get(_documents(task_id))
    assert before.status_code == 200, before.text
    assert before.json()["items"][0]["research_analysis"] == pinned

    material_url = f"{path}/materials/{material['material_id']}"
    reparse = client.post(f"{material_url}/reparse", headers=_key())
    assert reparse.status_code == 200 and reparse.json()["parse_id"] != segment["parse_id"]
    assert client.get(_documents(task_id)).content == before.content

    other_task = _task(client)
    other_source, other_block = _material(client, other_task)
    with database.session() as session:
        # Reproduce stale stored references without bypassing checks on the measured read.
        for label, fields in {
            "different hash": {"segment_content_hash": "0" * 64},
            "wrong quote span": {"quote_start": 0, "quote_end": len(QUOTE)},
            "missing segment": {"segment_id": "missing-from-pinned-parse"},
            "other task": {
                "material_id": other_source["material_id"],
                "parse_id": other_block["parse_id"],
                "segment_id": other_block["segment_id"],
            },
        }.items():
            session.execute(
                update(ResearchAnnotationRow)
                .where(ResearchAnnotationRow.annotation_id == ids[label])
                .values(**fields)
            )
        session.execute(
            update(ResearchMaterialRow)
            .where(ResearchMaterialRow.material_id == annotations["not ready"]["material_id"])
            .values(status="failed")
        )

    removed = client.delete(
        f"{path}/materials/{annotations['deleted']['material_id']}", headers=_key(),
    )
    assert removed.status_code == 204, removed.text
    unavailable = set(ids.values()) - {ids["historical"]}
    handoff = assert_handoff(unavailable)
    assert [str(row.annotation_id) for row in handoff.annotations] == [ids["historical"]]
    assert [str(annotation_id) for annotation_id in handoff.unavailable_annotation_ids] == [
        item["annotation_id"] for item in pinned["annotations"]
        if item["annotation_id"] in unavailable
    ]

    after = client.get(_documents(task_id))
    assert after.status_code == 200, after.text
    projected = after.json()["items"][0]["research_analysis"]
    assert set(projected["unavailable_annotation_ids"]) == unavailable
    expected_body = before.json()
    expected = expected_body["items"][0]["research_analysis"]
    expected["unavailable_annotation_ids"] = projected["unavailable_annotation_ids"]
    for item in expected["annotations"]:
        if item["annotation_id"] in unavailable:
            item["source_available"] = False
            item["unavailable_reason"] = "source_deleted"
    assert after.json() == expected_body

    with TestClient(client.app) as unauthenticated:
        anonymous = unauthenticated.get(_documents(task_id))
        assert anonymous.status_code == 401
        _authenticate(unauthenticated)
        forbidden = unauthenticated.get(_documents(task_id))
        assert forbidden.status_code == 404
