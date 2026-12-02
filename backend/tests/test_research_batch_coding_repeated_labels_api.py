"""The active batch route emits one immutable candidate per normalized label."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from test_research_analysis_api import _authenticate, _task

from qunxue_api.adapters.sqlite.research_analysis_repository import SqliteResearchAnalysisRepository
from qunxue_api.application.research_analysis import ResearchAnalysisApplication
from qunxue_api.application.research_batch_coding import _open_label
from qunxue_api.modules.research_analysis import BatchCodingRun, BatchCodingStatus

_PREFIX = (
    "会谈记录中，学生志愿小组先在例会上讨论场地、签到、排班和资料整理，"
    "之后根据每名成员的时间安排分配岗位。"
)
_DISTINCT = (
    "另外一份记录里，值班同学先核对补签日期。",
    "同一天实验小组独立填写了仪器交接单。",
    "其他活动取消后改用备用值班方案。",
)


def _headers():
    return {"Idempotency-Key": str(uuid4())}


def _material_with_segments(client, labels):
    user_id = _authenticate(client)
    task_id = _task(client)
    lines = [
        _PREFIX + f"该段记录第 {i} 位成员的时间。"
        if value == "A"
        else _DISTINCT[i % len(_DISTINCT)]
        for i, value in enumerate(labels)
    ]
    base = f"/api/research-tasks/{task_id}"
    uploaded = client.post(
        f"{base}/materials",
        headers=_headers(),
        data={"material_kind": "interview_transcript"},
        files={"file": ("合成会议记录.txt", "\n\n".join(lines).encode(), "text/plain")},
    )
    assert uploaded.status_code == 201, uploaded.text
    material_id = uploaded.json()["material_id"]
    detail = client.get(f"{base}/materials/{material_id}")
    assert detail.status_code == 200, detail.text
    blocks = detail.json()["segments"]
    assert [block["text"] for block in blocks] == lines
    assert len({block["segment_id"] for block in blocks}) == len(lines)
    actual_labels = [_open_label(line) for line in lines]
    assert len(set(actual_labels)) == labels.count("B") + bool(labels.count("A"))
    return user_id, task_id, material_id, blocks


def _counts(client, task_id):
    with client.app.state.database.session() as session:
        return [
            session.execute(
                text(f"select count(*) from {table} where task_id = :task"), {"task": task_id}
            ).scalar_one()
            for table in (
                "research_analysis_annotations",
                "research_analysis_codes",
                "research_analysis_write_requests",
                "research_batch_coding_runs",
            )
        ]


def _batch_url(task_id):
    return f"/api/research-tasks/{task_id}/batch-coding"


def _start(client, task_id, material_id, headers):
    response = client.post(
        _batch_url(task_id), params={"material_id": material_id}, headers=headers
    )
    assert response.status_code == 201, response.text
    return response.json()


def _analysis(client, task_id):
    response = client.get(f"/api/research-tasks/{task_id}/analysis")
    assert response.status_code == 200, response.text
    return response.json()


def _candidate_anchors(client, task_id, blocks, batch):
    snapshot = _analysis(client, task_id)
    indexes = {item["segment_id"]: index + 1 for index, item in enumerate(blocks)}
    index_by_annotation = {
        row["annotation_id"]: indexes[row["segment_id"]] for row in snapshot["annotations"]
    }
    assert [index_by_annotation[x] for x in batch["annotation_ids"]] == list(
        range(1, len(blocks) + 1)
    )
    codes = {row["code_id"]: row for row in snapshot["codes"]}
    assert set(codes) == set(batch["code_ids"])
    assert all(row["status"] == "candidate" for row in codes.values())
    return [
        [index_by_annotation[a] for a in codes[code_id]["annotation_ids"]]
        for code_id in batch["code_ids"]
    ]


@pytest.mark.parametrize(
    ("layout", "anchors"),
    [
        ("ABA", [[2], [1, 3]]),
        ("ABAA", [[2], [1, 3, 4]]),
        ("BBB", [[1], [2], [3]]),
    ],
)
def test_batch_groups_same_labels_in_source_order(plain_client, layout, anchors):
    client = plain_client
    _, task_id, material_id, blocks = _material_with_segments(client, layout)
    key = _headers()

    started = _start(client, task_id, material_id, key)
    assert started["status"] == "completed", started
    assert started["processed_segments"] == started["total_segments"] == len(layout)
    assert started["parse_version"] == 1
    assert _candidate_anchors(client, task_id, blocks, started) == anchors
    expected_counts = [len(layout), len(anchors), len(layout) + len(anchors), 1]
    assert _counts(client, task_id) == expected_counts

    assert _start(client, task_id, material_id, key) == started
    assert client.get(f"{_batch_url(task_id)}/{started['run_id']}").json() == started
    assert _counts(client, task_id) == expected_counts

    not_failed = client.post(f"{_batch_url(task_id)}/{started['run_id']}/retry", headers=_headers())
    assert not_failed.status_code == 422
    assert _counts(client, task_id) == expected_counts


def test_retry_after_proposal_before_checkpoint_reuses_the_same_complete_payload(
    plain_client, monkeypatch
):
    client = plain_client
    _, task_id, material_id, blocks = _material_with_segments(client, "ABA")
    original_save = SqliteResearchAnalysisRepository.save
    original_reserve = ResearchAnalysisApplication._reserve_agent_write
    keys_and_payloads = []
    thrown = False

    def fail_final_checkpoint_once(repository, run):
        nonlocal thrown
        if (
            run.status is BatchCodingStatus.PROCESSING
            and run.processed_segments == 3
            and not thrown
        ):
            thrown = True
            raise RuntimeError("synthetic failure before checkpoint")
        return original_save(repository, run)

    def observe_actual_reservation(application, **kwargs):
        payload = kwargs["payload"]
        if kwargs["operation"] == "propose_code" and len(payload["annotation_ids"]) == 2:
            keys_and_payloads.append(
                (kwargs["agent_run_id"], kwargs["agent_turn_id"], kwargs["tool_call_id"], payload)
            )
        return original_reserve(application, **kwargs)

    monkeypatch.setattr(SqliteResearchAnalysisRepository, "save", fail_final_checkpoint_once)
    monkeypatch.setattr(
        ResearchAnalysisApplication, "_reserve_agent_write", observe_actual_reservation
    )
    key = _headers()
    failed = _start(client, task_id, material_id, key)
    assert thrown and failed["status"] == "failed" and failed["processed_segments"] == 2
    assert len(failed["annotation_ids"]) == 2 and len(failed["code_ids"]) == 1
    assert failed["error_code"] == "RuntimeError"
    old = _analysis(client, task_id)
    assert len(old["annotations"]) == 3
    assert len(old["codes"]) == 2
    assert _counts(client, task_id) == [3, 2, 5, 1]

    response = client.post(f"{_batch_url(task_id)}/{failed['run_id']}/retry", headers=_headers())
    assert response.status_code == 200, response.text
    resumed = response.json()
    assert resumed["status"] == "completed" and resumed["retry_count"] == 1
    assert resumed["run_id"] == failed["run_id"] and resumed["processed_segments"] == 3
    assert resumed["annotation_ids"][:2] == failed["annotation_ids"]
    assert set(resumed["code_ids"]) == {item["code_id"] for item in old["codes"]}
    assert _candidate_anchors(client, task_id, blocks, resumed) == [[2], [1, 3]]
    assert len(keys_and_payloads) == 2 and keys_and_payloads[0] == keys_and_payloads[1]
    assert _analysis(client, task_id)["codes"] == old["codes"]
    assert _counts(client, task_id) == [3, 2, 5, 1]
    assert _start(client, task_id, material_id, key) == resumed


def test_old_incomplete_candidate_is_not_replaced_or_duplicated_on_retry(plain_client):
    client = plain_client
    owner, task_id, material_id, blocks = _material_with_segments(client, "AAB")
    key = _headers()
    now = datetime.now(UTC)
    with client.app.state.research_batch_coding_application_scope() as app:
        # Recreate the externally witnessed old partial state, using the same
        # real SQLite rows and old immutable per-label proposal receipt.
        run = app._batches.add(
            BatchCodingRun.queued(
                user_id=UUID(owner),
                task_id=UUID(task_id),
                material_id=UUID(material_id),
                parse_id=UUID(blocks[0]["parse_id"]),
                parse_version=1,
                idempotency_key=key["Idempotency-Key"],
                total_segments=3,
                now=now,
            )
        ).processing(now=now)
        material = app._materials.get(run.material_id, user_id=run.user_id, task_id=run.task_id)
        first, second, _ = app._segments(material, user_id=run.user_id, task_id=run.task_id)
        one = app._create_annotation(run, first, False)
        code = app._propose_code(run, _open_label(first.text), [one.annotation_id])
        app._create_annotation(run, second, False)
        old = app._batches.save(
            run.progress(
                processed_segments=1,
                annotation_id=one.annotation_id,
                code_id=code.code_id,
                low_confidence=False,
                segment_id=first.segment_id,
                now=now,
            ).fail(error_code="ResearchAnalysisIdempotencyConflict", now=now)
        )

    before = _analysis(client, task_id)
    assert _counts(client, task_id) == [2, 1, 3, 1]
    response = client.post(f"{_batch_url(task_id)}/{old.run_id}/retry", headers=_headers())
    assert response.status_code == 200, response.text
    same = response.json()
    assert same["status"] == "failed"
    assert same["error_code"] == "ResearchAnalysisIdempotencyConflict"
    assert same["processed_segments"] == 1 and same["retry_count"] == 1
    assert same["code_ids"] == [str(code.code_id)]
    assert same["annotation_ids"] == [str(one.annotation_id)]
    assert _analysis(client, task_id) == before
    assert _counts(client, task_id) == [2, 1, 3, 1]
