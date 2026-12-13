"""One bounded local transcription consumer. SQLite owns the queue, not this thread."""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from threading import Event, Lock, Thread
from time import monotonic, sleep
from uuid import UUID

from sqlalchemy import and_, or_, select, tuple_

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_material_transcription_cancel_repository import (
    SqliteTranscriptionCancellationRepository,
    TranscriptionCancellationReceipt,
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
    TranscriptionEnqueueReceipt,
    TranscriptionPhase,
    TranscriptionRecordingSource,
)
from qunxue_api.adapters.sqlite.research_material_transcription_ownership import (
    guard_installed,
    owned_transcription_slot,
)
from qunxue_api.adapters.sqlite.research_material_transcription_read_budget import (
    DEFAULT_KNOWN_TASK_READ_BUDGET,
    KnownTaskReadBudget,
)
from qunxue_api.adapters.sqlite.research_material_transcription_worker import (
    SqliteTranscriptionWorkerStep,
    TranscriptionStepOutcome,
)
from qunxue_api.modules.research_materials import (
    MaterialIdempotencyConflict,
    MaterialNotFound,
    MaterialStatus,
)
from qunxue_api.modules.transcription import (
    CheckpointedTranscriptionProvider,
    TranscriptionError,
    TranscriptionUnavailable,
    TranscriptVersionConflict,
)

logger = logging.getLogger(__name__)
_BATCH = 8
_MAX_PRE_SUBMIT_LEASES = 3


def _utc_now() -> datetime:
    return datetime.now(UTC)


class SqliteTranscriptionDispatch:
    """Hold no connection while waiting. A wakeup is just a hint to rescan durable work."""

    def __init__(
        self,
        database: Database,
        *,
        provider: CheckpointedTranscriptionProvider,
        clock: Callable[[], datetime] = _utc_now,
        lease_duration: timedelta = timedelta(minutes=12),
        scan_seconds: float = 2,
        wait_seconds: float = 180,
        read_budget: KnownTaskReadBudget = DEFAULT_KNOWN_TASK_READ_BUDGET,
    ) -> None:
        if not all(math.isfinite(n) and n > 0 for n in (scan_seconds, wait_seconds)):
            raise ValueError(
                "transcription scan and response deadlines must be finite and positive"
            )
        self._db = database
        self._clock = clock
        self._identity = provider.identity
        self._provider = provider
        self._scan_seconds = scan_seconds
        self._wait_seconds = wait_seconds
        self._jobs = SqliteTranscriptionJobRepository(
            database, clock=clock, read_budget=read_budget
        )
        self._cancels = SqliteTranscriptionCancellationRepository(database, clock=clock)
        self._worker = SqliteTranscriptionWorkerStep(
            database,
            provider=provider,
            read_original=self._read_original,
            clock=clock,
            lease_duration=lease_duration,
            read_budget=read_budget,
        )
        self._admission = Lock()
        self._running = Event()
        self._wake = Event()
        self._cursor: tuple[datetime, str] | None = None

    @property
    def available(self) -> bool:
        return self._running.is_set() and self._provider.identity == self._identity

    @property
    def name(self) -> str:
        return self._identity.provider_name

    def verify_schema(self) -> None:
        # Never create, repair or upgrade a deployment in application startup.
        with self._db.engine.connect() as connection:
            if connection.exec_driver_sql(
                "PRAGMA foreign_keys"
            ).scalar_one() != 1 or not connection.scalar(select(guard_installed())):
                raise TranscriptionUnavailable("transcription ownership guard not installed")
            for table in (jobs, slots, budgets):
                connection.execute(select(table).limit(0)).close()

    def _read_original(self, source: TranscriptionRecordingSource) -> bytes | None:
        with self._db.session() as session:
            return SqliteResearchMaterialRepository(session).get_original(
                source.material_id, user_id=source.user_id, task_id=source.task_id
            )

    def enqueue(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        idempotency_key: str,
        expected_base_parse_id: UUID | None,
    ) -> TranscriptionEnqueueReceipt:
        with self._admission:
            if not self.available:
                raise TranscriptionUnavailable("transcription worker not accepting jobs")
            if not idempotency_key.strip():
                raise TranscriptVersionConflict("转写请求缺少有效的幂等标识。")
            try:
                receipt = self._jobs.enqueue(
                    user_id=user_id,
                    task_id=task_id,
                    material_id=material_id,
                    idempotency_key=idempotency_key,
                    expected_base_parse_id=expected_base_parse_id,
                    expected_provider_key=self._identity.key,
                    processing_location=self._identity.processing_location,
                )
            except MaterialIdempotencyConflict as exc:
                raise TranscriptVersionConflict("该请求标识已用于其他操作。") from exc
        if receipt.created:
            self._wake.set()
        return receipt

    def cancel(
        self, *, user_id: UUID, task_id: UUID, material_id: UUID, parse_id: UUID
    ) -> TranscriptionCancellationReceipt | None:
        return self._cancels.cancel(
            user_id=user_id,
            task_id=task_id,
            material_id=material_id,
            parse_id=parse_id,
        )

    def _due(self) -> list[tuple[datetime, str, int, str, str, str, str]]:
        now = self._clock().astimezone(UTC).replace(tzinfo=None)
        request = ResearchMaterialReparseRequestRow
        query = (
            select(
                jobs.c.available_at,
                jobs.c.parse_id,
                jobs.c.lease_generation,
                jobs.c.phase,
                request.user_id,
                request.task_id,
                request.material_id,
            )
            .select_from(jobs.join(request, request.parse_id == jobs.c.parse_id))
            .where(
                jobs.c.provider_key == self._identity.key,
                jobs.c.available_at <= now,
                jobs.c.cancel_requested_at.is_(None),
                or_(
                    and_(
                        jobs.c.phase == TranscriptionPhase.QUEUED, jobs.c.lease_expires_at.is_(None)
                    ),
                    and_(
                        jobs.c.phase == TranscriptionPhase.LEASED_BEFORE_SUBMIT,
                        jobs.c.lease_expires_at <= now,
                    ),
                    and_(
                        jobs.c.phase == TranscriptionPhase.PROVIDER_PENDING,
                        or_(jobs.c.lease_expires_at.is_(None), jobs.c.lease_expires_at <= now),
                    ),
                ),
                owned_transcription_slot(),
            )
            .order_by(jobs.c.available_at, jobs.c.parse_id)
            .limit(_BATCH)
        )
        # Never let a page of revoked or otherwise unclaimable rows starve the tail.
        if self._cursor is not None:
            query = query.where(tuple_(jobs.c.available_at, jobs.c.parse_id) > self._cursor)
        with self._db.session() as session:
            return [tuple(row) for row in session.execute(query)]

    def run_once(self) -> bool:
        """Scan one bounded page. Selection grants no rights; all effects use a fresh CAS."""
        rows = self._due()
        self._cursor = rows[-1][:2] if len(rows) == _BATCH else None
        progress = False
        for _, parse, generation, phase, user, task, material in rows:
            if not self.available:
                break
            try:
                parse_id = UUID(parse)
                if (
                    phase == TranscriptionPhase.LEASED_BEFORE_SUBMIT
                    and generation >= _MAX_PRE_SUBMIT_LEASES
                ):
                    self._cancels.cancel(
                        parse_id=parse_id,
                        user_id=UUID(user),
                        task_id=UUID(task),
                        material_id=UUID(material),
                        expired_submission=(generation, self._identity.key),
                    )
                    continue
                result = self._worker.step(parse_id)
                if result == TranscriptionStepOutcome.RECORDING_UNAVAILABLE:
                    # Source mismatches are not a reason to upload stale bytes.
                    # Leave any concurrent owner alone; only stop this expired lease.
                    logger.warning("Transcription recording unavailable; bounded local retry.")
                progress |= result not in (
                    TranscriptionStepOutcome.NO_WORK,
                    TranscriptionStepOutcome.FENCE_CLOSED,
                )
            except Exception:
                # Provider, database and audio details must not reach the log.
                logger.warning("Transcription step interrupted; durable checkpoint retained.")
        return progress

    def _consume(self) -> None:
        while self._running.is_set():
            self._wake.clear()
            try:
                progress = self.run_once()
            except Exception:
                logger.warning("Transcription scan unavailable; retrying later.")
                progress = False
            if self._running.is_set() and not progress:
                self._wake.wait(self._scan_seconds)

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[None]:
        await asyncio.to_thread(self.verify_schema)
        with self._admission:
            if self._running.is_set():
                raise RuntimeError("a transcription consumer is already running")
            self._running.set()
            thread = Thread(target=self._consume, name="qunxue-transcription")
            try:
                thread.start()
            except BaseException:
                self._running.clear()
                raise
        try:
            yield
        finally:
            with self._admission:
                self._running.clear()
                self._wake.set()
            await asyncio.to_thread(thread.join)

    def start(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        idempotency_key: str,
        expected_base_parse_id: UUID | None,
    ) -> UUID:
        receipt = self.enqueue(
            user_id=user_id,
            task_id=task_id,
            material_id=material_id,
            idempotency_key=idempotency_key,
            expected_base_parse_id=expected_base_parse_id,
        )
        self.wait_for_version(
            user_id=user_id,
            task_id=task_id,
            material_id=material_id,
            parse_id=receipt.parse_id,
            wait=receipt.created,
        )
        return receipt.parse_id

    def wait_for_version(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        parse_id: UUID,
        wait: bool,
    ) -> None:
        """The deployed client expects a finished version (201), never a fake accepted DTO."""
        request, material = ResearchMaterialReparseRequestRow, ResearchMaterialRow
        query = (
            select(jobs.c.phase, jobs.c.lease_expires_at)
            .select_from(
                jobs.join(request, request.parse_id == jobs.c.parse_id).join(
                    material, material.material_id == request.material_id
                )
            )
            .where(
                jobs.c.parse_id == str(parse_id),
                jobs.c.provider_key == self._identity.key,
                request.user_id == str(user_id),
                request.task_id == str(task_id),
                request.material_id == str(material_id),
                material.user_id == request.user_id,
                material.task_id == request.task_id,
                material.status != MaterialStatus.DELETED.value,
            )
        )
        deadline = monotonic() + self._wait_seconds
        while True:
            with self._db.session() as session:
                row = session.execute(query).one_or_none()
            if row is None:
                raise MaterialNotFound(str(material_id))
            phase, expiry = row
            if phase == TranscriptionPhase.SUCCEEDED:
                return
            if phase == TranscriptionPhase.FAILED:
                raise TranscriptionError("transcription failed")
            if phase == TranscriptionPhase.SUBMISSION_UNCERTAIN:
                if expiry is None or expiry <= self._clock().astimezone(UTC).replace(tzinfo=None):
                    raise TranscriptVersionConflict(
                        "转写服务是否收到录音尚未确认，已暂停自动重试。"
                    )
            elif phase == TranscriptionPhase.READ_SUSPENDED:
                raise TranscriptVersionConflict("已暂停查询转写结果，原始媒体已保留。")
            elif phase not in (
                TranscriptionPhase.QUEUED,
                TranscriptionPhase.LEASED_BEFORE_SUBMIT,
                TranscriptionPhase.PROVIDER_PENDING,
            ):
                raise TranscriptVersionConflict("这次转写已停止，未重新提交录音。")
            remaining = deadline - monotonic()
            if not wait or remaining <= 0 or not self.available:
                raise TranscriptVersionConflict("转写已登记，请稍后刷新查看结果。")
            # A different process can also settle this job. Always re-read the DB.
            sleep(min(0.25, remaining))
