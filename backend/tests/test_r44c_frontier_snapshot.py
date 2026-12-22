from copy import deepcopy
from pathlib import Path

import pytest
from sqlalchemy import func, select

from qunxue_api.adapters.frontier_sources import LocalCorpusSourceAdapter
from qunxue_api.adapters.sqlite.base import Base
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.frontier_models import FrontierRecordRow, FrontierSnapshotRow
from qunxue_api.adapters.sqlite.frontier_repository import SqliteFrontierStore
from qunxue_api.bootstrap import create_frontier_worker
from qunxue_api.modules.frontier_knowledge import SourceSnapshot, content_hash
from qunxue_api.settings import Settings

SOURCE = "sociological-studies"
SOURCE_NAME = "社会学研究"
URL = "https://shxyj.ajcass.com/synthetic-replay-fixture"


def _record(version: str) -> dict:
    return {
        "id": "fixture-1",
        "source_name": SOURCE_NAME,
        "title": "合成的回放样本",
        "url": URL,
        "authors": ["合成作者"],
        "summary": f"{version} captured version",
        "verification_status": "lead_only",
        "material_type": "research_abstract",
        "verification_note": "offline synthetic fixture",
        "evidence": [
            {
                "locator": "abstract",
                "url": URL,
                "snippet": f"{version} captured abstract",
                "supports": ["summary"],
            }
        ],
    }


def _open(path: Path) -> tuple[Database, SqliteFrontierStore, Settings]:
    url = f"sqlite:///{path}"
    db = Database(url)
    settings = Settings(
        _env_file=None,
        database_url=url,
        runtime_mode="mock",
        frontier_allow_model_network=False,
    )
    return db, SqliteFrontierStore(db), settings


def _initialize(db: Database, store: SqliteFrontierStore) -> None:
    Base.metadata.create_all(
        db.engine,
        tables=[
            table for table in Base.metadata.tables.values() if table.name.startswith("frontier_")
        ],
    )
    store.configure_sources()


def _discover(store: SqliteFrontierStore, record: dict) -> str:
    corpus = {"records": [record]}
    cursor = next(s["cursor"] for s in store.list_sources() if s["source_id"] == SOURCE)
    return store.enqueue(
        "DISCOVER",
        SOURCE,
        f"replay:{SOURCE}:{content_hash(corpus)}",
        {"cursor": cursor},
    )


def _drain(worker, now: float) -> None:
    for _ in range(20):
        if not worker.run_once(now=now):
            return
    pytest.fail("local replay did not reach an idle queue")


def _row_counts(db: Database) -> tuple[int, int]:
    with db.session() as session:
        return (
            session.scalar(select(func.count()).select_from(FrontierRecordRow)),
            session.scalar(select(func.count()).select_from(FrontierSnapshotRow)),
        )


def _version_and_evidence(store: SqliteFrontierStore) -> tuple[int, str, str]:
    (record,) = store.list_records()
    snapshot = store.get_snapshot(record["snapshot_id"])
    return (
        record["version"],
        record["summary"],
        snapshot["original_input"]["evidence"][0]["snippet"],
    )


def test_local_corpus_adapter_owns_discovery_input() -> None:
    original = _record("A")
    expected = deepcopy(original)
    source = LocalCorpusSourceAdapter(SOURCE, SOURCE_NAME, [original])
    cursor = source.next_cursor
    original["title"] = "Caller after capture"
    original["evidence"][0]["supports"].append("late caller write")

    (candidate,) = source.discover(None)
    snapshot = source.fetch(candidate)
    assert candidate.title == expected["title"]
    assert candidate.content_hash == snapshot.content_hash == content_hash(expected)
    assert snapshot.metadata == expected
    assert source.discover(cursor) == ()


def test_source_snapshot_owns_metadata_and_returns_detached_json() -> None:
    expected = _record("A")
    external = deepcopy(expected)
    source = LocalCorpusSourceAdapter(SOURCE, SOURCE_NAME, [expected])
    (candidate,) = source.discover(None)
    original = source.fetch(candidate)
    snapshot = SourceSnapshot(
        original.snapshot_id,
        original.source_id,
        original.content_hash,
        original.scope,
        original.blocks,
        metadata=external,
    )
    external["evidence"][0]["supports"].append("late constructor write")
    metadata = snapshot.metadata
    assert metadata == expected
    metadata["evidence"][0]["snippet"] = "late consumer write"
    original.metadata["evidence"][0]["snippet"] = "late adapter consumer write"

    assert snapshot.metadata == source.fetch(candidate).metadata == expected
    assert content_hash(snapshot.metadata) == snapshot.content_hash
    assert snapshot.blocks[0].text == "A captured abstract"


def test_old_discovery_cannot_fetch_new_local_capture_after_reopening_sqlite(tmp_path) -> None:
    path = tmp_path / "replay.db"
    a = _record("A")
    b = _record("B")
    assert content_hash(a) != content_hash(b)
    db, store, settings = _open(path)
    try:
        _initialize(db, store)
        _discover(store, a)
        worker = create_frontier_worker(settings, store, {"records": [a]})
        assert worker.run_once(now=100)
        (pending,) = (job for job in store.list_jobs() if job["stage"] == "FETCH")
        assert pending["status"] == "pending"
        assert _row_counts(db) == (0, 0)
    finally:
        db.engine.dispose()

    db, store, settings = _open(path)
    try:
        worker = create_frontier_worker(settings, store, {"records": [b]})
        assert worker.run_once(now=101)
        old_fetch = next(job for job in store.list_jobs() if job["job_id"] == pending["job_id"])
        assert old_fetch["error"] == "SourceVersionMismatch"
        assert old_fetch["status"] == "blocked"
        assert old_fetch["attempt"] == 1
        assert _row_counts(db) == (0, 0)
        assert all(job["stage"] != "PARSE" for job in store.list_jobs())
        assert not worker.run_once(now=1000)

        new_discovery = _discover(store, b)
        _drain(worker, now=1000)
        assert _version_and_evidence(store) == (1, "B captured version", "B captured abstract")
        assert _row_counts(db) == (1, 1)
        assert _discover(store, b) == new_discovery
        assert not worker.run_once(now=1001)
        assert sorted(job["status"] for job in store.list_jobs() if job["stage"] == "FETCH") == [
            "blocked",
            "completed",
        ]
    finally:
        db.engine.dispose()


def test_valid_local_captures_update_once_and_keep_old_evidence(tmp_path) -> None:
    a = _record("A")
    b = _record("B")
    db, store, settings = _open(tmp_path / "history.db")
    try:
        _initialize(db, store)
        for now, record in ((100, a), (101, b)):
            discovery = _discover(store, record)
            worker = create_frontier_worker(settings, store, {"records": [record]})
            _drain(worker, now)
            assert _discover(store, record) == discovery
            assert not worker.run_once(now=now)

        assert _version_and_evidence(store) == (2, "B captured version", "B captured abstract")
        old = store.get_record("fixture-1")
        assert old["summary"] == "A captured version"
        old_snapshot = store.get_snapshot(old["snapshot_id"])
        assert old_snapshot["original_input"]["evidence"][0]["snippet"] == "A captured abstract"
        assert _row_counts(db) == (2, 2)
    finally:
        db.engine.dispose()


def test_exact_old_capture_can_be_resumed_explicitly(tmp_path) -> None:
    a = _record("A")
    b = _record("B")
    db, store, settings = _open(tmp_path / "resume.db")
    try:
        _initialize(db, store)
        _discover(store, a)
        original = create_frontier_worker(settings, store, {"records": [a]})
        assert original.run_once(now=100)
        wrong_capture = create_frontier_worker(settings, store, {"records": [b]})
        assert wrong_capture.run_once(now=101)
        assert not original.run_once(now=102)
        assert store.resume_blocked() == 1

        _drain(original, now=200)
        assert _version_and_evidence(store) == (1, "A captured version", "A captured abstract")
        assert _row_counts(db) == (1, 1)
        (fetch,) = (job for job in store.list_jobs() if job["stage"] == "FETCH")
        assert (fetch["status"], fetch["error"]) == ("completed", None)
    finally:
        db.engine.dispose()
