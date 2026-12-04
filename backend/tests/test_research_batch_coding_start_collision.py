"""True SQLite concurrent starts preserve the committed receipt for one intent."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier, Lock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_research_analysis_api import _authenticate, _task
from test_research_batch_coding_commit_boundary import _counts, _headers

from qunxue_api.adapters.sqlite.research_analysis_repository import SqliteResearchAnalysisRepository
from qunxue_api.application.research_batch_coding import ResearchBatchCodingApplication

_TEXT = (
    "周会上大家先讨论如何准备下月的报名资料。\n\n"
    "图书馆另外一组同学整理了新设备的交接记录。\n\n"
    "月底志愿者安排了一次集体核对和讨论。"
).encode()


def _ready_material(owner):
    task_id = _task(owner)
    row = owner.post(
        f"/api/research-tasks/{task_id}/materials",
        headers=_headers(),
        data={"material_kind": "interview_transcript"},
        files={"file": ("合成访谈.txt", _TEXT, "text/plain")},
    )
    assert row.status_code == 201 and row.json()["status"] == "ready"
    return task_id, row.json()["material_id"]


def _overlap_starts(monkeypatch, owner, task_id, material_id, keys):
    """Align only the initially empty lookups, then use the original DB writes."""
    barrier = Barrier(2, timeout=7)
    observed_lock = Lock()
    seen: list[str] = []
    original = SqliteResearchAnalysisRepository.get_by_idempotency

    def after_lookup(repository, **options):
        found = original(repository, **options)
        token = options["idempotency_key"]
        if (
            str(options["task_id"]) == task_id
            and str(options["material_id"]) == material_id
            and token in keys
            and found is None
        ):
            with observed_lock:
                seen.append(token)
            barrier.wait()
        return found

    def start(token):
        with TestClient(
            owner.app,
            cookies=dict(owner.cookies),
            raise_server_exceptions=False,
        ) as client:
            return client.post(
                f"/api/research-tasks/{task_id}/batch-coding",
                params={"material_id": material_id},
                headers={"Idempotency-Key": token},
            )

    with monkeypatch.context() as m:
        m.setattr(SqliteResearchAnalysisRepository, "get_by_idempotency", after_lookup)
        with ThreadPoolExecutor(max_workers=2) as workers:
            replies = list(workers.map(start, keys))
    assert sorted(seen) == sorted(keys)
    return replies


@pytest.mark.parametrize("fail_first", [False, True], ids=["complete", "failed"])
def test_same_intent_returns_original_committed_batch_without_processing_twice(
    plain_client, monkeypatch, fail_first
):
    owner = plain_client
    _authenticate(owner)
    task_id, material_id = _ready_material(owner)
    key = str(uuid4())
    path = f"/api/research-tasks/{task_id}/batch-coding"
    database = owner.app.state.database.engine.url.database
    db = Path(database)
    process_lock = Lock()
    processed: list[str] = []
    original_process = ResearchBatchCodingApplication._process
    original_propose = ResearchBatchCodingApplication._propose_code
    faulted = False

    def monitor(service, run, *, segments=None):
        if str(run.task_id) == task_id:
            with process_lock:
                processed.append(str(run.run_id))
        return original_process(service, run, segments=segments)

    def controlled_fault(service, run, label, annotation_ids):
        nonlocal faulted
        if fail_first and str(run.task_id) == task_id and not faulted:
            faulted = True
            raise RuntimeError("fixture-only transient code-write failure")
        return original_propose(service, run, label, annotation_ids)

    monkeypatch.setattr(ResearchBatchCodingApplication, "_process", monitor)
    monkeypatch.setattr(ResearchBatchCodingApplication, "_propose_code", controlled_fault)
    replies = _overlap_starts(monkeypatch, owner, task_id, material_id, (key, key))
    assert [reply.status_code for reply in replies] == [201, 201]
    assert replies[0].content == replies[1].content
    saved = replies[0].json()
    assert processed == [saved["run_id"]]
    read_url = f"{path}/{saved['run_id']}"
    assert owner.get(read_url).content == replies[0].content

    if fail_first:
        assert saved["status"] == "failed" and saved["processed_segments"] == 0
        assert saved["retry_count"] == 0 and _counts(db, task_id) == (1, 1, 0, 1)
    else:
        assert saved["status"] == "completed" and saved["processed_segments"] == 3
        assert _counts(db, task_id) == (1, 3, 3, 6)

    # Once the failure is actually visible, a later intentional same-key start
    # still recovers it through the pre-existing retry behavior.
    explicit = owner.post(
        path,
        params={"material_id": material_id},
        headers={"Idempotency-Key": key},
    )
    assert explicit.status_code == 201 and explicit.json()["status"] == "completed"
    assert explicit.json()["run_id"] == saved["run_id"]
    if fail_first:
        assert explicit.json()["retry_count"] == 1 and processed == [saved["run_id"]] * 2
    else:
        assert explicit.content == replies[0].content and processed == [saved["run_id"]]
    assert _counts(db, task_id) == (1, 3, 3, 6)

    with TestClient(owner.app) as outsider:
        assert outsider.get(read_url).status_code == 401
        _authenticate(outsider)
        no_access = outsider.post(
            path,
            params={"material_id": material_id},
            headers={"Idempotency-Key": key},
        )
        assert no_access.status_code == 404
        assert no_access.json()["error"]["code"] == "research_task_not_found"
        assert outsider.get(read_url).status_code == 404
    assert _counts(db, task_id) == (1, 3, 3, 6)


def test_overlapping_different_keys_remain_distinct_batch_intents(plain_client, monkeypatch):
    owner = plain_client
    _authenticate(owner)
    task_id, material_id = _ready_material(owner)
    keys = tuple(str(uuid4()) for _ in range(2))
    replies = _overlap_starts(monkeypatch, owner, task_id, material_id, keys)
    assert [r.status_code for r in replies] == [201, 201]
    vals = [r.json() for r in replies]
    assert all(x["status"] == "completed" and x["processed_segments"] == 3 for x in vals)
    assert vals[0]["run_id"] != vals[1]["run_id"]
    assert set(vals[0]["annotation_ids"]).isdisjoint(vals[1]["annotation_ids"])
    assert set(vals[0]["code_ids"]).isdisjoint(vals[1]["code_ids"])
    db = Path(owner.app.state.database.engine.url.database)
    assert _counts(db, task_id) == (2, 6, 6, 12)
