"""The registered matrix-cell write reads one owned position, not its project's whole table."""
from collections import Counter
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import event
from test_research_analysis_api import _annotation, _authenticate, _material, _task

from qunxue_api.adapters.sqlite import research_analysis_repository as sqlite_analysis
from qunxue_api.modules.research_analysis import CaseThemeMatrixCell, MatrixSubjectKind
from qunxue_api.modules.research_analysis.service import ResearchAnalysisService


def _headers():
    return {"Idempotency-Key": str(uuid4())}


def _create(client, base, resource, body, status=200):
    response = client.post(base + resource, headers=_headers(), json=body)
    assert response.status_code == status, response.text
    return response.json()


def test_single_cell_write_does_not_read_other_matrix_bodies(plain_client, monkeypatch):
    client = plain_client
    _authenticate(client)
    task_id = _task(client)
    base = f"/api/research-tasks/{task_id}/analysis"
    matrix_path = base + "/workspace/matrix-cell"
    cases = []
    for label in ("家庭 A", "家庭 B"):
        material, segment = _material(client, task_id, filename=f"{label}.txt")
        mark = _annotation(client, task_id, material, segment, case_label=label)
        case = _create(client, base, "/workspace/cases", {
            "case_ref": label, "display_label": label, "summary": "按材料归纳的合成个案。",
            "annotation_ids": [mark["annotation_id"]],
        })
        cases.append((case["profile_id"], mark["annotation_id"]))
    code = _create(client, base, "/codes", {
        "label": "照护分工", "definition": "各成员照护安排。",
        "annotation_ids": [mark for _, mark in cases], "rationale": "已核对原文。",
    }, 201)
    first, second = (
        {"case_profile_id": case, "subject_kind": "code", "subject_id": code["code_id"],
         "annotation_ids": [mark], "summary": "归纳该个案的实际安排。"}
        for case, mark in cases
    )
    seeded = client.put(matrix_path, headers=_headers(), json=first)
    assert seeded.status_code == 200, seeded.text

    engine = client.app.state.database.engine
    converted = Counter()
    relevant_writes = []
    original = sqlite_analysis._matrix_cell

    def record(row):
        if row is not None:
            converted[row.cell_id] += 1
        return original(row)

    def count(_conn, _cursor, statement, _parameters, *_rest):
        if statement.lstrip().lower().startswith(("insert", "update", "delete", "replace")):
            relevant_writes.append(statement)

    monkeypatch.setattr(sqlite_analysis, "_matrix_cell", record)
    event.listen(engine, "before_cursor_execute", count)
    try:
        created = client.put(matrix_path, headers=_headers(), json=second)
        assert created.status_code == 200 and created.json()["version"] == 1
        assert converted == {created.json()["cell_id"]: 1}
        assert len(relevant_writes) == 1

        converted.clear()
        relevant_writes.clear()
        revision = first | {"summary": "签回细节已核实。", "expected_version": 1}
        response = client.put(matrix_path, headers=_headers(), json=revision)
        assert response.status_code == 200, response.text
        cell_id = seeded.json()["cell_id"]
        assert (response.json()["cell_id"], response.json()["version"]) == (cell_id, 2)
        assert converted == {cell_id: 2}
        assert len(relevant_writes) == 1

        converted.clear()
        relevant_writes.clear()
        stale = client.put(matrix_path, headers=_headers(), json=revision)
        assert stale.status_code == 409
        assert converted == {cell_id: 1}
        assert not relevant_writes

        converted.clear()
        workspace = client.get(base)
        assert workspace.status_code == 200
        rows = workspace.json()["workspace"]["matrix_cells"]
        assert {row["cell_id"]: row["version"] for row in rows} == {
            cell_id: 2, created.json()["cell_id"]: 1,
        }
        assert converted == {cell_id: 1, created.json()["cell_id"]: 1}
        assert not relevant_writes
    finally:
        event.remove(engine, "before_cursor_execute", count)


def test_memory_repository_matches_full_matrix_position_and_owner():
    repository = ResearchAnalysisService.in_memory()._repository
    key = {
        "user_id": UUID(int=1), "task_id": UUID(int=2), "case_profile_id": UUID(int=3),
        "subject_kind": MatrixSubjectKind.CODE, "subject_id": UUID(int=4),
    }
    common = {
        "summary": "合成", "annotation_ids": (UUID(int=10),), "memo_ids": (),
        "finding_kinds": (), "now": datetime(2026, 12, 2, tzinfo=UTC),
    }
    expected = repository.add_matrix_cell(CaseThemeMatrixCell.create(**key, **common))
    other_key = key | {"subject_kind": MatrixSubjectKind.THEME}
    alternate = repository.add_matrix_cell(CaseThemeMatrixCell.create(**other_key, **common))

    assert repository.get_matrix_cell_by_position(**key) is expected
    assert repository.get_matrix_cell_by_position(**other_key) is alternate
    for field in ("user_id", "task_id", "case_profile_id", "subject_id"):
        assert repository.get_matrix_cell_by_position(**(key | {field: UUID(int=99)})) is None
