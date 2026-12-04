"""The native project export follows confirmed source deletion without rewriting history."""

from hashlib import sha256
from io import BytesIO
from uuid import UUID, uuid4
from zipfile import ZipFile

from fastapi.testclient import TestClient
from test_research_analysis_api import _annotation, _material
from test_research_project_exchange_api import _create_existing_research, _register

from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.modules.research_exchange import (
    import_qdpx,
    open_research_project_archive,
    validate_qdpx,
)


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _archive(client: TestClient, path: str):
    response = client.post(path, headers=_key())
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    assert response.headers["x-qunxue-artifact-sha256"] == sha256(response.content).hexdigest()
    opened = open_research_project_archive(response.content)
    assert opened.valid, opened.errors
    validation = validate_qdpx(opened.qdpx)
    assert validation.valid, validation.errors
    qdpx = import_qdpx(opened.qdpx).project
    with ZipFile(BytesIO(response.content)) as zip_file:
        originals = {
            name.split("/")[2]: zip_file.read(name)
            for name in zip_file.namelist()
            if name.startswith("data/materials/") and name.endswith("/original")
        }
    return (
        opened,
        {str(source.source_id): source for source in qdpx.sources},
        originals,
        (response.headers["x-qunxue-exchange-id"]),
    )


def test_new_archive_tombstones_annotations_for_an_explicitly_deleted_material(
    plain_client: TestClient,
) -> None:
    client = plain_client
    user_id = _register(client)["user"]["user_id"]
    task_id = str(_create_existing_research(client)["task_id"])
    project_path = f"/api/research-tasks/{task_id}"
    archive_path = f"{project_path}/exchange/archive"
    quote_a, quote_b = "合成访谈甲参加自理互助", "合成访谈乙参加协作照护"
    text_a, text_b = f"第一组：{quote_a}。", f"第二组：{quote_b}。"
    material_a, segment_a = _material(client, task_id, filename="合成甲.txt", text=text_a)
    material_b, segment_b = _material(client, task_id, filename="合成乙.txt", text=text_b)
    a_id, b_id = material_a["material_id"], material_b["material_id"]
    annotation_a = _annotation(client, task_id, material_a, segment_a, quote=quote_a)
    annotation_b = _annotation(client, task_id, material_b, segment_b, quote=quote_b)
    note_a, note_b = annotation_a["annotation_id"], annotation_b["annotation_id"]
    code = client.post(
        f"{project_path}/analysis/codes",
        headers=_key(),
        json={
            "label": "合成互助",
            "definition": "合成访谈中出现的互助实践",
            "annotation_ids": [note_a, note_b],
            "rationale": "两份合成访谈提供不同观察。",
        },
    )
    assert code.status_code == 201, code.text

    before, qdpx_before, originals_before, first_exchange = _archive(client, archive_path)
    native_before = before.recovery_manifest["analysis"]
    annotations_before = {item["annotation_id"]: item for item in native_before["annotations"]}
    assert set(annotations_before) == {note_a, note_b}
    assert annotations_before[note_a]["source_available"] is True
    assert annotations_before[note_a]["quote"] == quote_a
    assert annotations_before[note_b]["source_available"] is True
    assert annotations_before[note_b]["quote"] == quote_b
    assert set(qdpx_before) == {a_id, b_id}
    assert {str(item.selection_id) for item in qdpx_before[a_id].selections} == {note_a}
    assert {str(item.selection_id) for item in qdpx_before[b_id].selections} == {note_b}
    assert originals_before == {a_id: text_a.encode(), b_id: text_b.encode()}

    deleted = client.delete(f"{project_path}/materials/{a_id}", headers=_key())
    assert deleted.status_code == 204, deleted.text
    live = client.get(f"{project_path}/analysis")
    assert live.status_code == 200
    live_a = next(item for item in live.json()["annotations"] if item["annotation_id"] == note_a)
    assert live_a["source_available"] is False
    assert live_a["quote"] is None
    assert live_a["unavailable_reason"] == "source_deleted"

    after, qdpx_after, originals_after, second_exchange = _archive(client, archive_path)
    native_after = after.recovery_manifest["analysis"]
    annotations_after = {item["annotation_id"]: item for item in native_after["annotations"]}
    assert set(annotations_after) == {note_a, note_b}
    records = {
        item["material_id"]: item for item in after.recovery_manifest["materials"]["records"]
    }
    assert records[a_id]["status"] == "deleted" and records[a_id]["deleted_at"]
    assert records[b_id]["status"] == "ready"
    assert qdpx_after == {b_id: qdpx_before[b_id]}
    assert originals_after == {b_id: text_b.encode()}
    assert native_after["codes"] == native_before["codes"]
    assert native_after["codes"][0]["annotation_ids"] == [note_a, note_b]
    assert after.recovery_manifest["extensions"] == before.recovery_manifest["extensions"]
    assert any(
        loss.object_type == "material"
        and loss.object_id == a_id
        and loss.disposition == "tombstone_only"
        for loss in after.exchange_report.losses
    )
    audit = client.get(f"{project_path}/exchange/audit")
    assert audit.status_code == 200
    export_events = [
        item for item in audit.json()["items"] if item["event_type"] == "project.exported"
    ]
    assert len(export_events) == 2
    assert {item["payload"]["exchange_id"] for item in export_events} == {
        first_exchange,
        second_exchange,
    }
    assert all(
        item["actor_id"] == user_id and item["object_id"] == task_id for item in export_events
    )
    assert {
        item["payload"]["exchange_id"]
        for item in after.audit_events
        if item["event_type"] == "project.exported"
    } == {first_exchange, second_exchange}

    with client.app.state.database.session() as session:
        rows = SqliteResearchAnalysisRepository(session).list_annotations(
            user_id=UUID(user_id), task_id=UUID(task_id)
        )
    stored_a = next(row for row in rows if str(row.annotation_id) == note_a)
    assert stored_a.quote == quote_a
    assert stored_a.quote_hash == annotations_before[note_a]["quote_hash"]

    with TestClient(client.app) as outsider:
        assert outsider.post(archive_path, headers=_key()).status_code == 401
        _register(outsider)
        assert outsider.post(archive_path, headers=_key()).status_code == 404
        assert outsider.get(f"{project_path}/exchange/audit").status_code == 404

    assert annotations_after[note_b] == annotations_before[note_b]
    assert annotations_after[note_a] == {
        **annotations_before[note_a],
        "quote": "",
        "source_available": False,
        "unavailable_reason": "source_deleted",
    }
