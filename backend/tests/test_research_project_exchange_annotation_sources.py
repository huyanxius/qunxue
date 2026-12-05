"""Fresh project archives use the same exact source state as the analysis workspace."""

from hashlib import sha256
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from test_research_analysis_api import _annotation, _material
from test_research_project_archive_document_sources import _capture_archive_sql
from test_research_project_exchange_api import _create_existing_research, _register

from qunxue_api import bootstrap
from qunxue_api.modules.research_exchange import import_qdpx, open_research_project_archive
from qunxue_api.modules.research_materials import MaterialParseError


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _export(client: TestClient, project: str):
    response = client.post(f"{project}/exchange/archive", headers=_key())
    assert response.status_code == 200, response.text
    assert response.headers["x-qunxue-artifact-sha256"] == sha256(response.content).hexdigest()
    opened = open_research_project_archive(response.content)
    assert opened.valid, opened.errors
    sources = {str(item.source_id): item for item in import_qdpx(opened.qdpx).project.sources}
    annotations = {
        item["annotation_id"]: item for item in opened.recovery_manifest["analysis"]["annotations"]
    }
    return response.content, opened, sources, annotations


def test_fresh_archive_reconciles_pinned_annotations_when_same_source_reparse_fails(
    plain_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = plain_client
    _register(client)
    task_id = str(_create_existing_research(client)["task_id"])
    project = f"/api/research-tasks/{task_id}"
    quote, control_quote = "合成甲访谈中的照护主题", "合成乙访谈中的背景证据"
    original = f"第一份访谈：{quote}。".encode()
    first_material, segment_one = _material(
        client, task_id, filename="合成甲.txt", text=original.decode()
    )
    control_material, control_segment = _material(
        client, task_id, filename="合成乙.txt", text=f"第二份访谈：{control_quote}。"
    )
    material_id = first_material["material_id"]
    control_material_id = control_material["material_id"]
    material_path = f"{project}/materials/{material_id}"
    first = _annotation(client, task_id, first_material, segment_one, quote=quote)["annotation_id"]
    control = _annotation(
        client, task_id, control_material, control_segment, quote=control_quote
    )["annotation_id"]

    reparse = client.post(f"{material_path}/reparse", headers=_key())
    assert reparse.status_code == 200, reparse.text
    detail = client.get(material_path)
    assert detail.status_code == 200, detail.text
    segment_two = detail.json()["segments"][0]
    assert segment_one["parse_id"] != segment_two["parse_id"]
    assert segment_one["segment_id"] != segment_two["segment_id"]
    second = _annotation(
        client, task_id, reparse.json(), segment_two, quote=quote, case_label="甲的第二次录入"
    )["annotation_id"]

    old_bytes, old_archive, old_sources, before = _export(client, project)
    old_sha = sha256(old_bytes).hexdigest()
    assert before[first]["source_available"] is before[second]["source_available"] is True
    assert {str(item.selection_id) for item in old_sources[material_id].selections} == {second}
    assert {str(item.selection_id) for item in old_sources[control_material_id].selections} == {
        control
    }

    def controlled_failure(*, filename: str, **_kwargs):
        assert filename == "合成甲.txt"
        raise MaterialParseError("fixture_parse_failed", "Deterministic local parser failure")

    with monkeypatch.context() as patch:
        patch.setattr(bootstrap, "parse_material", controlled_failure)
        failed = client.post(f"{material_path}/reparse", headers=_key())
    assert failed.status_code == 422, failed.text
    assert client.get(material_path).json()["status"] == "failed"

    live = client.get(f"{project}/analysis")
    assert live.status_code == 200, live.text
    live_annotations = {row["annotation_id"]: row for row in live.json()["annotations"]}
    failed_archive, failed_opened, failed_sources, after = _export(client, project)
    for annotation_id in (first, second):
        assert live_annotations[annotation_id]["source_available"] is False
        assert live_annotations[annotation_id]["unavailable_reason"] == "source_unavailable"
        assert live_annotations[annotation_id]["quote"] is None
        assert after[annotation_id] == {
            **before[annotation_id],
            "source_available": False,
            "unavailable_reason": "source_unavailable",
            "quote": "",
        }
    assert after[control] == before[control]
    assert failed_sources[control_material_id] == old_sources[control_material_id]
    assert not failed_sources[material_id].selections
    assert any(
        loss.object_id == second
        and loss.object_type == "analysis_annotation"
        and loss.field == "source_version"
        and loss.disposition == "omitted"
        for loss in failed_opened.exchange_report.losses
    )

    original_entry = f"data/materials/{material_id}/original"
    with ZipFile(BytesIO(old_bytes)) as old_zip, ZipFile(BytesIO(failed_archive)) as failed_zip:
        assert failed_zip.read(original_entry) == old_zip.read(original_entry) == original
    parse_ids = {
        row["parse_id"] for row in failed_opened.recovery_manifest["materials"]["parses"]
        if row["material_id"] == material_id
    }
    assert {segment_one["parse_id"], segment_two["parse_id"]} <= parse_ids
    assert sha256(old_bytes).hexdigest() == old_sha
    reopened = open_research_project_archive(old_bytes)
    assert reopened.valid
    assert reopened.recovery_manifest == old_archive.recovery_manifest

    task_before = client.get(project).json()
    preview = client.post(
        f"{project}/exchange/qdpx-preview",
        headers=_key(),
        files={"file": ("preview.qdpx", failed_opened.qdpx, "application/vnd.qdpx")},
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["valid"] is True
    assert preview.json()["validation_scope"] == "official-xsd"
    assert preview.json()["restored"] is False
    assert preview.json()["project"]["source_count"] == 2
    assert client.get(project).json() == task_before
    assert client.get(f"{project}/analysis").json() == live.json()

    retry = client.post(f"{material_path}/reparse", headers=_key())
    assert retry.status_code == 200, retry.text
    _, _, retry_sources, states = _export(client, project)
    assert states == before
    assert not retry_sources[material_id].selections
    assert retry_sources[control_material_id] == old_sources[control_material_id]

    deleted = client.delete(material_path, headers=_key())
    assert deleted.status_code == 204, deleted.text
    _, _, deleted_sources, after_delete = _export(client, project)
    assert material_id not in deleted_sources
    for annotation_id in (first, second):
        assert after_delete[annotation_id] == {
            **before[annotation_id],
            "source_available": False,
            "unavailable_reason": "source_deleted",
            "quote": "",
        }
    assert after_delete[control] == before[control]


def test_archive_annotation_state_adds_no_queries_per_pinned_anchor(
    plain_client: TestClient,
) -> None:
    from uuid import UUID

    from test_research_project_archive_document_sources import QUOTE, _seed_scale_annotations

    client = plain_client
    owner = UUID(_register(client)["user"]["user_id"])
    task_id = str(_create_existing_research(client)["task_id"])
    project = f"/api/research-tasks/{task_id}"
    body = "\n\n".join(f"第 {index} 条合成访谈：{QUOTE}。" for index in range(400))
    material, _ = _material(client, task_id, filename="合成材料容量.txt", text=body)
    detail = client.get(f"{project}/materials/{material['material_id']}")
    assert detail.status_code == 200, detail.text
    segments = detail.json()["segments"]
    assert len(segments) == 400

    def counts(expected, before):
        _seed_scale_annotations(client, owner, task_id, segments[before:expected])
        with _capture_archive_sql(client) as (_, entries, transactions):
            _, _, _, annotations = _export(client, project)
        assert len(annotations) == expected
        assert all(item["source_available"] for item in annotations.values())
        assert transactions and transactions[0] is not None
        assert all(tx is transactions[0] for tx in transactions)
        commands = [sql for sql, tx in entries if tx is transactions[0]]
        selects = sum(sql.startswith(("select ", "with ")) for sql in commands)
        batches = sum(sql.startswith("with requested_analysis_anchors") for sql in commands)
        writes = sum(
            sql.startswith(("insert ", "update ", "delete ", "replace ")) for sql in commands
        )
        return selects, batches, writes

    few, many = counts(5, 0), counts(400, 5)
    assert few[1:] == (1, 3)
    assert many[1:] == (2, 3)
    assert many[0] - few[0] == many[1] - few[1]
