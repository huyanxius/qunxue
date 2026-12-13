"""Exercise the actual queue and process death, not a preselected in-memory job."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from shutil import copyfile
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import event, func, select, update
from test_transcription_api import _wav_sample

from qunxue_api.adapters.sqlite import ResearchTaskRow, UserRow
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.professional_material_model import MaterialArchiveProfileRow
from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlockRow,
    ResearchMaterialParseVersionRow,
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_material_transcription_cancel_repository import (
    SqliteTranscriptionCancellationRepository,
    TranscriptionCancellationState,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_jobs as jobs,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_read_budgets as budgets,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_slots as slots,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_repository import (
    SqliteTranscriptionJobRepository,
    TranscriptionJobLease,
)
from qunxue_api.adapters.sqlite.research_material_transcription_read_budget import (
    KnownTaskReadBudget,
)
from qunxue_api.adapters.sqlite.transcription_dispatch import SqliteTranscriptionDispatch
from qunxue_api.modules.research_materials import (
    ConsentScope,
    MaterialArchiveProfile,
    MaterialKind,
    ModelProcessingScope,
)
from qunxue_api.modules.transcription import (
    KnownTaskObservation,
    KnownTaskState,
    ParsedTranscript,
    ProcessingLocation,
    TranscriptionPolicyDenied,
    TranscriptionUnavailable,
    TranscriptionWorkerIdentity,
    TranscriptSegment,
    TranscriptVersionConflict,
)

NOW = datetime(2026, 12, 13, 10, 0, 0, tzinfo=UTC)
TTL = timedelta(seconds=5)
LOCAL = ProcessingLocation.LOCAL
IDENTITY = TranscriptionWorkerIdentity("local-test", "fixture-generation-a", LOCAL)
SAMPLE = ParsedTranscript("fixture", (TranscriptSegment(0, "合成录音。", 0, 70),))
HANDLE = "fixture-receipt-A"


@dataclass(frozen=True)
class Media:
    user_id: UUID
    task_id: UUID
    material_id: UUID

    def add(self, db: Database, key: str = "queue-test") -> UUID:
        return (
            SqliteTranscriptionJobRepository(db, clock=lambda: NOW)
            .enqueue(
                user_id=self.user_id,
                task_id=self.task_id,
                material_id=self.material_id,
                expected_base_parse_id=None,
                expected_provider_key=IDENTITY.key,
                processing_location=LOCAL,
                idempotency_key=key,
            )
            .parse_id
        )


def _media(db: Database) -> Media:
    user_id, task_id = uuid4(), uuid4()
    with db.session(immediate=True) as session:
        session.add(
            UserRow(
                user_id=str(user_id),
                email=f"{user_id}@example.invalid",
                password_hash="fake",
                created_at=NOW,
                updated_at=NOW,
            )
        )
        session.flush()
        session.add(
            ResearchTaskRow(
                task_id=str(task_id),
                user_id=str(user_id),
                entry_type="direct_input",
                status="draft",
                version=1,
                idempotency_key="init",
                entry_mode="existing_research",
                lifecycle_status="in_progress",
                project_title="Synthetic",
                created_at=NOW,
                updated_at=NOW,
            )
        )
        session.flush()
        value = SqliteResearchMaterialRepository(session).create(
            user_id=user_id,
            task_id=task_id,
            idempotency_key="synthetic-wave",
            filename="fixture.wav",
            media_type="audio/wav",
            content=_wav_sample(),
            material_kind=MaterialKind.INTERVIEW_TRANSCRIPT,
            now=NOW,
        )
        SqliteProfessionalMaterialRepository(session).save_profile(
            MaterialArchiveProfile.create(
                user_id=user_id,
                task_id=task_id,
                material_id=value.material_id,
                model_processing_scope=ModelProcessingScope.LOCAL_ONLY,
                now=NOW,
            )
        )
    return Media(user_id, task_id, value.material_id)


@pytest.fixture(scope="module")
def migrated(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("transcription") / "head.sqlite"
    with pytest.MonkeyPatch.context() as env:
        env.setenv("QUNXUE_DATABASE_URL", f"sqlite:///{path}")
        command.upgrade(Config(str(Path(__file__).parents[1] / "alembic.ini")), "head")
    return path


@pytest.fixture
def db(migrated: Path, tmp_path: Path) -> Iterator[Database]:
    path = tmp_path / "fixture.sqlite"
    copyfile(migrated, path)
    instance = Database(f"sqlite:///{path}")
    try:
        yield instance
    finally:
        instance.engine.dispose()


def _job(db: Database, parse: UUID) -> dict:
    with db.engine.connect() as c:
        return dict(c.execute(select(jobs).where(jobs.c.parse_id == str(parse))).mappings().one())


def _count(db: Database, table) -> int:
    with db.session() as session:
        return session.scalar(select(func.count()).select_from(table))


class Provider:
    identity = IDENTITY

    def __init__(self, effect: Callable[[str], None]) -> None:
        self.effect = effect

    def submit_once(self, *, filename, media_type, content, effect_is_current):
        assert effect_is_current() and media_type == "audio/wav" and content == _wav_sample()
        self.effect("submit")
        return HANDLE

    def read_known_task(self, task_id, *, read_is_current):
        assert task_id == HANDLE and read_is_current(HANDLE)
        self.effect("read")
        if not read_is_current(HANDLE):
            return None
        self.effect("download")
        return KnownTaskObservation(HANDLE, KnownTaskState.READY, SAMPLE)


def _restart(url: str, tape: str, crash: str) -> None:
    db = Database(url)

    def effect(stage: str) -> None:
        with Path(tape).open("a") as output:
            output.write(stage + "\n")
            output.flush()
            os.fsync(output.fileno())
        if crash == stage:
            os._exit(74)

    @event.listens_for(db.engine, "after_cursor_execute")
    def stop_on_commit(_con, _cur, sql, params, *_rest):
        if sql.startswith("UPDATE research_material_transcription_jobs SET phase="):
            if params[0] == "succeeded" and crash == "write":
                effect("write")
            if params[0] == "submission_uncertain" and crash == "intent":
                # Crash inside the transaction: there is still no remote permission.
                effect("intent")

    dispatch = SqliteTranscriptionDispatch(
        db,
        provider=Provider(effect),
        scan_seconds=0.02,
        clock=lambda: NOW if crash else NOW + TTL,
        lease_duration=TTL,
    )

    async def consume() -> None:
        async with dispatch.lifespan():
            for _ in range(500):
                with db.engine.connect() as c:
                    phase, expiry = c.execute(select(jobs.c.phase, jobs.c.lease_expires_at)).one()
                if phase == "succeeded":
                    return
                # The same phase also protects an in-flight, still-live grant.
                # Do not shut down the consumer between sending and binding it.
                if (
                    not crash
                    and phase == "submission_uncertain"
                    and (expiry is None or expiry <= (NOW + TTL).replace(tzinfo=None))
                ):
                    return
                await asyncio.sleep(0.01)
            raise AssertionError("queue did not recover")

    asyncio.run(consume())
    assert not dispatch.available
    db.engine.dispose()


@pytest.mark.parametrize(
    ("fault", "durable_phase", "effects"),
    [
        ("intent", "leased_before_submit", ["intent", "submit", "read", "download"]),
        ("submit", "submission_uncertain", ["submit"]),
        ("download", "provider_pending", ["submit", "read", "download", "read", "download"]),
        ("write", "provider_pending", ["submit", "read", "download", "write", "read", "download"]),
    ],
)
def test_actual_abrupt_exit_recovers_by_scan_without_given_id(
    db: Database, tmp_path: Path, fault: str, durable_phase: str, effects: list[str]
) -> None:
    media = _media(db)
    parse = media.add(db)
    tape = tmp_path / "effects.txt"
    for mode in (fault, ""):
        result = subprocess.run(
            [sys.executable, __file__, str(db.engine.url), str(tape), mode],
            capture_output=True,
            text=True,
            check=False,
            timeout=40,
        )
        assert result.returncode == (74 if mode else 0), result.stderr
        if mode:
            assert _job(db, parse)["phase"] == durable_phase
            assert _count(db, ResearchMaterialParseVersionRow) == 0
            assert _count(db, ResearchMaterialBlockRow) == 0
            assert _count(db, slots) == 1
    assert tape.read_text().splitlines() == effects
    assert media.add(db) == parse
    assert _count(db, ResearchMaterialReparseRequestRow) == _count(db, jobs) == 1
    if fault == "submit":
        assert _job(db, parse)["phase"] == "submission_uncertain"
        with pytest.raises(TranscriptVersionConflict):
            media.add(db, "must-not-submit-again")
        assert _count(db, ResearchMaterialParseVersionRow) == _count(db, budgets) == 0
    else:
        assert _job(db, parse)["phase"] == "succeeded"
        assert (
            _count(db, ResearchMaterialParseVersionRow) == _count(db, ResearchMaterialBlockRow) == 1
        )
        with db.engine.connect() as c:
            assert c.scalar(select(budgets.c.attempts_granted)) == effects.count("read")
        assert _count(db, slots) == 0
    with db.session() as session:
        assert (
            SqliteResearchMaterialRepository(session).get_original(
                media.material_id,
                user_id=media.user_id,
                task_id=media.task_id,
            )
            == _wav_sample()
        )


def test_exclusive_claim_expired_writer_fenced_and_late_cancel_scoped(db: Database) -> None:
    media = _media(db)
    parse = media.add(db)
    other = Database(str(db.engine.url))
    try:
        barrier = Barrier(2)

        def race(database: Database) -> TranscriptionJobLease | None:
            barrier.wait(timeout=5)
            return SqliteTranscriptionJobRepository(database, clock=lambda: NOW).claim(
                parse, expires_at=NOW + TTL
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(race, (db, other)))
        [first] = [claim for claim in claims if claim is not None]
        assert claims.count(None) == 1
        late = SqliteTranscriptionJobRepository(other, clock=lambda: NOW + TTL)
        newer = late.claim(parse, expires_at=NOW + 2 * TTL)
        assert newer is not None and newer.generation == first.generation + 1
        assert (
            late.mark_submission_uncertain(
                first,
                expected_provider_key=IDENTITY.key,
                processing_location=LOCAL,
            )
            is None
        )
        cancel = SqliteTranscriptionCancellationRepository(db, clock=lambda: NOW + TTL)
        assert (
            cancel.cancel(
                user_id=uuid4(),
                task_id=media.task_id,
                material_id=media.material_id,
                parse_id=parse,
            )
            is None
        )
        receipt = cancel.cancel(
            user_id=media.user_id,
            task_id=media.task_id,
            material_id=media.material_id,
            parse_id=parse,
        )
        assert (
            receipt is not None
            and receipt.state == TranscriptionCancellationState.RELEASED_BEFORE_SUBMIT
        )
        assert media.add(db) == parse and media.add(db, "explicit-retry") != parse
    finally:
        other.engine.dispose()


def test_consent_and_same_clock_old_writes_invalidate_even_an_identical_status(
    db: Database,
) -> None:
    media = _media(db)
    parse = media.add(db)
    store = SqliteTranscriptionJobRepository(db, clock=lambda: NOW)
    lease = store.claim(parse, expires_at=NOW + TTL)
    assert lease is not None
    with db.session(immediate=True) as session:
        session.execute(update(ResearchMaterialRow).values(status="parsing"))
    assert _count(db, slots) == 0
    assert (
        store.mark_submission_uncertain(
            lease, expected_provider_key=IDENTITY.key, processing_location=LOCAL
        )
        is None
    )
    forbidden = _media(db)
    with db.session(immediate=True) as session:
        session.execute(
            update(MaterialArchiveProfileRow).values(consent_scope=ConsentScope.WITHDRAWN.value)
        )
    with pytest.raises(TranscriptionPolicyDenied):
        forbidden.add(db, "forbidden")


def test_missing_or_forged_trigger_cannot_be_waved_through_by_its_name(db: Database) -> None:
    dispatch = SqliteTranscriptionDispatch(db, provider=Provider(pytest.fail))
    dispatch.verify_schema()
    name = "research_material_transcription_slot_invalidate"
    with db.engine.begin() as c:
        c.exec_driver_sql("DROP TRIGGER " + name)
        c.exec_driver_sql(
            f"CREATE TRIGGER {name} AFTER UPDATE ON research_materials BEGIN SELECT 1; END"
        )
    with pytest.raises(TranscriptionUnavailable):
        dispatch.verify_schema()
    with pytest.raises(TranscriptionUnavailable):
        _media(db).add(db)


def test_known_handle_retry_budget_persists_with_no_resubmission(db: Database) -> None:
    media = _media(db)
    parse = media.add(db)
    store = SqliteTranscriptionJobRepository(
        db, clock=lambda: NOW, read_budget=KnownTaskReadBudget(maximum_attempts=1)
    )
    lease = store.claim(parse, expires_at=NOW + TTL)
    assert lease is not None
    pending = store.mark_submission_uncertain(
        lease, expected_provider_key=IDENTITY.key, processing_location=LOCAL
    )
    assert pending is not None and store.record_provider_task_id(pending, provider_task_id=HANDLE)
    grant = store.claim_poll(
        parse, expected_provider_key=IDENTITY.key, processing_location=LOCAL, expires_at=NOW + TTL
    )
    assert grant is not None and grant.read_attempt == 1
    retry = SqliteTranscriptionJobRepository(db, clock=lambda: NOW + TTL)
    assert (
        retry.claim_poll(
            parse,
            expected_provider_key=IDENTITY.key,
            processing_location=LOCAL,
            expires_at=NOW + 2 * TTL,
        )
        is None
    )
    assert not retry.poll_read_is_current(grant, HANDLE)
    assert _job(db, parse)["phase"] == "provider_read_suspended"
    assert media.add(db) == parse
    with pytest.raises(TranscriptVersionConflict):
        media.add(db, "different-key")


def test_receipt_cannot_authorize_a_second_recording(db: Database) -> None:
    store = SqliteTranscriptionJobRepository(db, clock=lambda: NOW)
    for first in (True, False):
        media = _media(db)
        parse = media.add(db)
        lease = store.claim(parse, expires_at=NOW + TTL)
        assert lease
        intent = store.mark_submission_uncertain(
            lease, expected_provider_key=IDENTITY.key, processing_location=LOCAL
        )
        assert intent
        assert store.record_provider_task_id(intent, provider_task_id=HANDLE) is first
    assert _count(db, budgets) == 1
    assert _job(db, parse)["phase"] == "submission_uncertain"
    assert _job(db, parse)["provider_task_id"] is None
    assert (
        store.claim_poll(
            parse,
            expires_at=NOW + TTL,
            expected_provider_key=IDENTITY.key,
            processing_location=LOCAL,
        )
        is None
    )


if __name__ == "__main__":
    _restart(*sys.argv[1:])
