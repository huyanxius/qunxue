"""SQLite admission, checkpoints and fenced leases for transcription jobs."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from uuid import UUID, uuid4

from sqlalchemy import and_, func, insert, or_, select, update
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlobRow,
    ResearchMaterialReparseRequestRow,
)
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    PRE_EFFECT_CANCELLATION_RELEASED,
    READ_BUDGET_SUSPENDED,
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
from qunxue_api.adapters.sqlite.research_material_transcription_ownership import (
    guard_installed,
    owned_transcription_slot,
)
from qunxue_api.adapters.sqlite.research_material_transcription_read_budget import (
    DEFAULT_KNOWN_TASK_READ_BUDGET,
    KnownTaskReadBudget,
    active_read_budget,
    matching_read_budget,
)
from qunxue_api.modules.research_intake import ResearchTaskNotFound
from qunxue_api.modules.research_materials import (
    MaterialIdempotencyConflict,
    MaterialNotFound,
    MaterialStatus,
    ResearchMaterial,
)
from qunxue_api.modules.transcription import (
    ProcessingLocation,
    TranscriptionPolicyDenied,
    TranscriptionUnavailable,
    TranscriptVersionConflict,
    valid_transcription_handle,
)

_MAX_GENERATION = (1 << 63) - 1


class TranscriptionPhase(StrEnum):
    QUEUED = "queued"
    LEASED_BEFORE_SUBMIT = "leased_before_submit"
    SUBMISSION_UNCERTAIN = "submission_uncertain"
    PROVIDER_PENDING = "provider_pending"
    READ_SUSPENDED = READ_BUDGET_SUSPENDED
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    RELEASED_BEFORE_SUBMIT = PRE_EFFECT_CANCELLATION_RELEASED


@dataclass(frozen=True, slots=True)
class TranscriptionEnqueueReceipt:
    parse_id: UUID
    created: bool


@dataclass(frozen=True, slots=True)
class TranscriptionJobLease:
    parse_id: UUID
    generation: int
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class TranscriptionRecordingSource:
    user_id: UUID
    task_id: UUID
    material_id: UUID
    filename: str = field(repr=False)
    media_type: str
    size_bytes: int
    content_hash: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class TranscriptionSubmissionClaim:
    lease: TranscriptionJobLease
    source: TranscriptionRecordingSource = field(repr=False)


class TranscriptionLeaseWindowElapsed(ValueError):
    """The proposed lease window ended before its SQLite CAS."""


@dataclass(frozen=True, slots=True)
class TranscriptionSubmissionIntent:
    """In-memory grant to bind this invocation's direct response, not a recovery token."""

    _lease: TranscriptionJobLease
    _provider_key: str
    _location: ProcessingLocation
    _issuer: object = field(repr=False)


@dataclass(frozen=True, slots=True)
class TranscriptionPollLease:
    parse_id: UUID
    generation: int
    expires_at: datetime
    provider_key: str
    provider_task_id: str = field(repr=False)
    processing_location: ProcessingLocation
    read_attempt: int = 1


class TranscriptionPollRelease(StrEnum):
    DEFERRED = "deferred"
    READ_SUSPENDED = "read_suspended"


class SqliteTranscriptionJobRepository:
    """Every transition requires an owned slot and an SQLite write fence."""

    def __init__(
        self,
        database: Database,
        *,
        clock: Callable[[], datetime],
        read_budget: KnownTaskReadBudget = DEFAULT_KNOWN_TASK_READ_BUDGET,
    ) -> None:
        self._database = database
        self._clock = clock
        self._read_budget = read_budget
        self._submission_issuer = object()

    def enqueue(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        idempotency_key: str,
        expected_base_parse_id: UUID | None,
        expected_provider_key: str,
        processing_location: ProcessingLocation,
    ) -> TranscriptionEnqueueReceipt:
        """Reserve an automatic job and claim the material together; never send media.

        The provider key identifies the complete configuration, including its
        processing location. The expected base prevents new jobs on stale reads;
        a matching idempotent retry returns the original receipt regardless of
        the later base. Only this entry point may create automatic jobs.
        """
        _validate_provider(expected_provider_key, processing_location)
        key = idempotency_key.strip()
        if not key or len(key) > 128:
            raise ValueError("idempotency_key must be nonblank and at most 128 characters")
        if self._database.engine.dialect.name != "sqlite":
            raise ValueError("transcription enqueue requires SQLite write locking")
        scope = {"user_id": user_id, "task_id": task_id}
        request = ResearchMaterialReparseRequestRow
        with self._database.session(immediate=True) as session:
            if not session.scalar(select(guard_installed())):
                raise TranscriptionUnavailable("transcription ownership guard not installed")
            if (
                session.scalar(
                    select(ResearchTaskRow.task_id).where(
                        ResearchTaskRow.task_id == str(task_id),
                        ResearchTaskRow.user_id == str(user_id),
                    )
                )
                is None
            ):
                raise ResearchTaskNotFound(str(task_id))
            materials = SqliteResearchMaterialRepository(session)
            material = materials.get(material_id, user_id=user_id, task_id=task_id)
            if material is None or not material.material_format.is_media:
                raise MaterialNotFound(str(material_id))
            profile = SqliteProfessionalMaterialRepository(session).get_profile(
                material_id, **scope
            )
            if profile is None or not profile.allows_model_processing(
                external=processing_location is ProcessingLocation.EXTERNAL
            ):
                raise TranscriptionPolicyDenied(
                    f"{processing_location.value} model processing is not allowed"
                )
            existing = session.execute(
                select(request.material_id, request.parse_id, jobs.c.provider_key)
                .select_from(request)
                .outerjoin(jobs, request.parse_id == jobs.c.parse_id)
                .where(
                    request.user_id == str(user_id),
                    request.task_id == str(task_id),
                    request.idempotency_key == key,
                )
            ).one_or_none()
            if existing is not None:
                bound_material, parse_id, bound_provider = existing
                if bound_material != str(material_id):
                    raise MaterialIdempotencyConflict(
                        "idempotency key was already used for another material"
                    )
                # Old imports, corrections and synchronous submissions can all
                # reserve parses. No job row means this is not an automatic retry.
                if bound_provider is None or bound_provider != expected_provider_key:
                    raise MaterialIdempotencyConflict(
                        "idempotency key belongs to a different transcription request"
                    )
                return TranscriptionEnqueueReceipt(UUID(parse_id), created=False)
            if material.current_parse_id != expected_base_parse_id:
                raise TranscriptVersionConflict("material changed before transcription enqueue")
            # Check the sidecar as well as PARSING: a changed material pointer,
            # expired lease or requested cancellation cannot retire a live job.
            # Unknown phases fail closed. Only explicitly settled phases permit new work.
            active = session.scalar(
                select(jobs.c.parse_id)
                .select_from(request)
                .join(jobs, request.parse_id == jobs.c.parse_id)
                .where(
                    request.user_id == str(user_id),
                    request.task_id == str(task_id),
                    request.material_id == str(material_id),
                    jobs.c.phase.not_in(
                        (
                            TranscriptionPhase.SUCCEEDED,
                            TranscriptionPhase.FAILED,
                            TranscriptionPhase.RELEASED_BEFORE_SUBMIT,
                        )
                    ),
                )
                .limit(1)
            )
            if active is not None or material.status is MaterialStatus.PARSING:
                raise TranscriptVersionConflict("another transcription or parse is active")
            # Scope was proven above. Check presence without loading audio under the lock.
            if (
                session.scalar(
                    select(ResearchMaterialBlobRow.material_id).where(
                        ResearchMaterialBlobRow.material_id == str(material_id)
                    )
                )
                is None
            ):
                raise MaterialNotFound(str(material_id))
            now = _sqlite_utc(self._clock()).replace(tzinfo=UTC)
            parse_id = uuid4()
            reserved = materials.reserve_and_begin_transcription(
                material_id,
                **scope,
                idempotency_key=key,
                parse_id=parse_id,
                now=now,
                expected_current_version=material.current_parse_version,
            )
            if reserved.parse_id != parse_id:
                raise MaterialIdempotencyConflict("idempotency key is already reserved")
            session.execute(
                insert(jobs).values(
                    parse_id=str(parse_id),
                    phase=TranscriptionPhase.QUEUED,
                    lease_generation=0,
                    available_at=now,
                    base_parse_id=(
                        str(material.current_parse_id)
                        if material.current_parse_id is not None
                        else None
                    ),
                    provider_key=expected_provider_key,
                    updated_at=now,
                )
            )
            # Attach ownership only after begin_reparse's state UPDATE. Legacy
            # material state changes invalidate slots transactionally in SQLite.
            session.execute(
                insert(slots).values(
                    material_id=str(material_id),
                    parse_id=str(parse_id),
                    prior_status=material.status.value,
                    prior_last_error_code=material.last_error_code,
                    prior_parse_version=material.current_parse_version,
                )
            )
        return TranscriptionEnqueueReceipt(parse_id, created=True)

    def claim(self, parse_id: UUID, *, expires_at: datetime) -> TranscriptionJobLease | None:
        with self._database.session(immediate=True) as session:
            now, expiry = _future_lease(self._clock(), expires_at)
            return _take_fresh_lease(session, parse_id, now, expiry, _fresh_fence(parse_id, now))

    def claim_submission(
        self,
        parse_id: UUID,
        *,
        expected_provider_key: str,
        processing_location: ProcessingLocation,
        expires_at: datetime,
    ) -> TranscriptionSubmissionClaim | None:
        """Acquire fresh work only for the configured provider and read authorized metadata."""
        _validate_provider(expected_provider_key, processing_location)
        key_matches = jobs.c.provider_key == expected_provider_key
        with self._database.session(immediate=True) as session:
            now, expiry = _future_lease(self._clock(), expires_at)
            material = _scoped_material(
                session, (*_fresh_fence(parse_id, now), key_matches), processing_location
            )
            if material is None:
                return None
            now, _ = _future_lease(self._clock(), expires_at)
            lease = _take_fresh_lease(
                session, parse_id, now, expiry, (*_fresh_fence(parse_id, now), key_matches)
            )
            if lease is None:
                return None
            return TranscriptionSubmissionClaim(
                lease=lease,
                source=TranscriptionRecordingSource(
                    user_id=material.user_id,
                    task_id=material.task_id,
                    material_id=material.material_id,
                    filename=material.original_filename,
                    media_type=material.media_type,
                    size_bytes=material.size_bytes,
                    content_hash=material.content_hash,
                ),
            )

    def renew(
        self, lease: TranscriptionJobLease, *, expires_at: datetime
    ) -> TranscriptionJobLease | None:
        with self._database.session(immediate=True) as session:
            now, expires_at = _future_lease(self._clock(), expires_at)
            generation = session.scalar(
                update(jobs)
                .where(
                    *_pre_submit_fence(lease, now),
                    jobs.c.lease_expires_at < expires_at,
                )
                .values(lease_expires_at=expires_at, updated_at=now)
                .returning(jobs.c.lease_generation)
            )
        if generation is None:
            return None
        return TranscriptionJobLease(lease.parse_id, generation, expires_at.replace(tzinfo=UTC))

    def mark_submission_uncertain(
        self,
        lease: TranscriptionJobLease,
        *,
        expected_provider_key: str,
        processing_location: ProcessingLocation,
    ) -> TranscriptionSubmissionIntent | None:
        """Commit an intent before the first effect; this never proves anything was sent."""
        _validate_provider(expected_provider_key, processing_location)
        with self._database.session(immediate=True) as session:
            key_matches = jobs.c.provider_key == expected_provider_key
            fence = (*_pre_submit_fence(lease, _sqlite_utc(self._clock())), key_matches)
            if not _has_scoped_material(session, fence, processing_location):
                return None
            now = _sqlite_utc(self._clock())
            # Scope reads can outlast the lease; refresh the cutoff before the write.
            recorded = session.scalar(
                update(jobs)
                .where(*_pre_submit_fence(lease, now), key_matches)
                .values(phase=TranscriptionPhase.SUBMISSION_UNCERTAIN, updated_at=now)
                .returning(jobs.c.lease_generation)
            )
        if recorded is None:
            return None
        return TranscriptionSubmissionIntent(
            lease, expected_provider_key, processing_location, self._submission_issuer
        )

    def submission_is_current(self, intent: TranscriptionSubmissionIntent) -> bool:
        """Revalidate an existing one-invocation intent immediately before a remote step.

        This check never issues another intent or authorizes retrying an unknown POST.
        No database lock is held across network I/O.
        """
        if intent._issuer is not self._submission_issuer:
            return False
        return self._continuation_is_current(
            lambda now: _submission_fence(intent, now), intent._location
        )

    def hold_unknown_reply(self, intent: TranscriptionSubmissionIntent) -> None:
        """A returned timeout is immediately distinguishable from an in-flight submit.

        Process death may leave the deadline intact. Neither state is ever reclaimable.
        """
        if intent._issuer is not self._submission_issuer:
            return
        with self._database.session(immediate=True) as session:
            now = _sqlite_utc(self._clock())
            session.execute(
                update(jobs)
                .where(*_submission_fence(intent, now))
                .values(
                    lease_expires_at=None, updated_at=now, error_code="transcription_reply_unknown"
                )
            )

    def poll_read_is_current(self, lease: TranscriptionPollLease, task_id: str) -> bool:
        """Check the exact known-handle lease and the adapter's requested ID."""
        if task_id != lease.provider_task_id:
            return False
        return self._continuation_is_current(
            lambda now: _poll_fence(lease, now), lease.processing_location
        )

    def _continuation_is_current(
        self,
        fence: Callable[[datetime], tuple[ColumnElement[bool], ...]],
        location: ProcessingLocation,
    ) -> bool:
        with self._database.session(immediate=True) as session:
            if not _has_scoped_material(session, fence(_sqlite_utc(self._clock())), location):
                return False
            # The policy read can outlast the lease. The SQLite writer lock keeps
            # scope, policy and slot stable while the deadline is refreshed.
            return (
                session.scalar(select(jobs.c.parse_id).where(*fence(_sqlite_utc(self._clock()))))
                is not None
            )

    def record_provider_task_id(
        self, intent: TranscriptionSubmissionIntent, *, provider_task_id: str
    ) -> bool:
        """Bind a direct submit reply, never a guessed ID from a provider task listing."""
        if intent._issuer is not self._submission_issuer:
            return False
        if not valid_transcription_handle(provider_task_id):
            raise ValueError("provider_task_id must be an opaque task identifier")

        with self._database.session(immediate=True) as session:
            if not _has_scoped_material(
                session, _submission_fence(intent, _sqlite_utc(self._clock())), intent._location
            ):
                return False
            now = _sqlite_utc(self._clock())
            # A provider receipt may never authorize reading another recording.
            # BEGIN IMMEDIATE excludes another binder; the ledger also enforces it.
            if (
                session.scalar(
                    select(budgets.c.parse_id).where(
                        budgets.c.provider_key == intent._provider_key,
                        budgets.c.provider_task_id == provider_task_id,
                    )
                )
                is not None
            ):
                return False
            recorded = session.scalar(
                update(jobs)
                .where(*_submission_fence(intent, now))
                .values(
                    phase=TranscriptionPhase.PROVIDER_PENDING,
                    provider_task_id=provider_task_id,
                    lease_expires_at=None,
                    available_at=now,
                    updated_at=now,
                )
                .returning(jobs.c.lease_generation)
            )
            if recorded is not None:
                session.execute(
                    insert(budgets).values(
                        parse_id=str(intent._lease.parse_id),
                        provider_key=intent._provider_key,
                        provider_task_id=provider_task_id,
                        bound_at=now,
                        deadline_at=now + self._read_budget.lifetime,
                        maximum_attempts=self._read_budget.maximum_attempts,
                        attempts_granted=0,
                    )
                )
        return recorded is not None

    def claim_poll(
        self,
        parse_id: UUID,
        *,
        expected_provider_key: str,
        processing_location: ProcessingLocation,
        expires_at: datetime,
    ) -> TranscriptionPollLease | None:
        """Charge one durable grant before any I/O; a crashed attempt is not refunded."""
        _validate_provider(expected_provider_key, processing_location)

        def fence(now: datetime) -> tuple[ColumnElement[bool], ...]:
            return (
                jobs.c.parse_id == str(parse_id),
                jobs.c.phase == TranscriptionPhase.PROVIDER_PENDING,
                jobs.c.provider_key == expected_provider_key,
                jobs.c.cancel_requested_at.is_(None),
                owned_transcription_slot(),
                or_(jobs.c.lease_expires_at.is_(None), jobs.c.lease_expires_at <= now),
                func.typeof(jobs.c.lease_generation) == "integer",
                jobs.c.lease_generation > 0,
                jobs.c.lease_generation < _MAX_GENERATION,
            )

        with self._database.session(immediate=True) as session:
            now, expiry = _future_lease(self._clock(), expires_at)
            row = session.execute(
                select(
                    jobs.c.provider_task_id,
                    budgets.c.bound_at,
                    budgets.c.deadline_at,
                    budgets.c.attempts_granted,
                    budgets.c.maximum_attempts,
                )
                .select_from(jobs.join(budgets, and_(*matching_read_budget())))
                .where(
                    *fence(now),
                    budgets.c.bound_at <= now,
                    or_(
                        jobs.c.available_at <= now,
                        budgets.c.deadline_at <= now,
                        budgets.c.attempts_granted >= budgets.c.maximum_attempts,
                    ),
                )
            ).one_or_none()
            if row is None:
                return None
            handle, bound_at, deadline, granted, maximum = row
            if not valid_transcription_handle(handle) or not _has_scoped_material(
                session, (*fence(now), jobs.c.provider_task_id == handle), processing_location
            ):
                return None
            now = _sqlite_utc(self._clock())
            if expiry <= now or now < bound_at:
                return None
            matched = (*fence(now), jobs.c.provider_task_id == handle)
            if deadline <= now or granted >= maximum:
                session.execute(
                    update(jobs)
                    .where(*matched)
                    .values(**_read_suspended_values(now, deadline_reached=deadline <= now))
                )
                return None
            expiry = min(expiry, deadline)
            generation = session.scalar(
                update(jobs)
                .where(*matched, jobs.c.available_at <= now)
                .values(
                    lease_generation=jobs.c.lease_generation + 1,
                    lease_expires_at=expiry,
                    updated_at=now,
                )
                .returning(jobs.c.lease_generation)
            )
            if generation is None:
                return None
            attempt = session.scalar(
                update(budgets)
                .where(
                    budgets.c.parse_id == str(parse_id),
                    budgets.c.provider_key == expected_provider_key,
                    budgets.c.provider_task_id == handle,
                    budgets.c.bound_at <= now,
                    budgets.c.deadline_at > now,
                    budgets.c.attempts_granted == granted,
                    budgets.c.attempts_granted < budgets.c.maximum_attempts,
                )
                .values(attempts_granted=budgets.c.attempts_granted + 1)
                .returning(budgets.c.attempts_granted)
            )
            if attempt is None:
                # Never hand out a lease without charging its grant.
                raise RuntimeError("transcription read grant could not be recorded")
        return TranscriptionPollLease(
            parse_id,
            generation,
            expiry.replace(tzinfo=UTC),
            expected_provider_key,
            handle,
            processing_location,
            read_attempt=attempt,
        )

    def renew_poll(
        self, lease: TranscriptionPollLease, *, expires_at: datetime
    ) -> TranscriptionPollLease | None:
        with self._database.session(immediate=True) as session:
            now, expiry = _future_lease(self._clock(), expires_at)
            if not _has_scoped_material(
                session, _poll_fence(lease, now), lease.processing_location
            ):
                return None
            deadline, _, _ = _read_budget_for_lease(session, lease)
            expiry = min(expiry, deadline)
            now = _sqlite_utc(self._clock())
            renewed = session.scalar(
                update(jobs)
                .where(*_poll_fence(lease, now), jobs.c.lease_expires_at < expiry)
                .values(lease_expires_at=expiry, updated_at=now)
                .returning(jobs.c.lease_generation)
            )
        return None if renewed is None else replace(lease, expires_at=expiry.replace(tzinfo=UTC))

    def release_poll(self, lease: TranscriptionPollLease, *, retry_after: timedelta) -> bool:
        """Release a poll attempt for later readback; keep the original handle and parse ID."""
        return self.finish_poll_attempt(lease, retry_after=retry_after) is not None

    def finish_poll_attempt(
        self, lease: TranscriptionPollLease, *, retry_after: timedelta
    ) -> TranscriptionPollRelease | None:
        if retry_after < timedelta():
            raise ValueError("poll retry delay must be nonnegative")
        with self._database.session(immediate=True) as session:
            now = _sqlite_utc(self._clock())
            if not _has_scoped_material(
                session, _poll_fence(lease, now), lease.processing_location
            ):
                return None
            deadline, granted, maximum = _read_budget_for_lease(session, lease)
            now = _sqlite_utc(self._clock())
            if deadline <= now:
                return None
            leased_attempt_is_last = granted == maximum
            values = (
                _read_suspended_values(now, deadline_reached=False)
                if leased_attempt_is_last
                else dict(
                    lease_expires_at=None,
                    available_at=now + min(retry_after, deadline - now),
                    updated_at=now,
                )
            )
            released = session.scalar(
                update(jobs)
                .where(*_poll_fence(lease, now))
                .values(**values)
                .returning(jobs.c.lease_generation)
            )
        if released is None:
            return None
        return (
            TranscriptionPollRelease.READ_SUSPENDED
            if leased_attempt_is_last
            else TranscriptionPollRelease.DEFERRED
        )


def _read_budget_for_lease(
    session: Session, lease: TranscriptionPollLease
) -> tuple[datetime, int, int]:
    return (
        session.execute(
            select(
                budgets.c.deadline_at, budgets.c.attempts_granted, budgets.c.maximum_attempts
            ).where(
                budgets.c.parse_id == str(lease.parse_id),
                budgets.c.provider_key == lease.provider_key,
                budgets.c.provider_task_id == lease.provider_task_id,
            )
        )
        .tuples()
        .one()
    )


def _read_suspended_values(now: datetime, *, deadline_reached: bool) -> dict[str, object]:
    return {
        "phase": TranscriptionPhase.READ_SUSPENDED,
        "lease_expires_at": None,
        "updated_at": now,
        "error_code": (
            "transcription_read_deadline_elapsed"
            if deadline_reached
            else "transcription_read_attempts_exhausted"
        ),
    }


def _has_scoped_material(
    session: Session,
    fence: tuple[ColumnElement[bool], ...],
    location: ProcessingLocation,
) -> bool:
    return _scoped_material(session, fence, location) is not None


def _scoped_material(
    session: Session,
    fence: tuple[ColumnElement[bool], ...],
    location: ProcessingLocation,
) -> ResearchMaterial | None:
    request = ResearchMaterialReparseRequestRow
    row = session.execute(
        select(request.user_id, request.task_id, request.material_id, jobs.c.base_parse_id)
        .select_from(jobs)
        .join(request, request.parse_id == jobs.c.parse_id)
        .join(
            ResearchTaskRow,
            and_(
                ResearchTaskRow.task_id == request.task_id,
                ResearchTaskRow.user_id == request.user_id,
            ),
        )
        .where(*fence)
    ).one_or_none()
    if row is None:
        return None
    raw_user, raw_task, raw_material, base_parse_id = row
    scope = {"user_id": UUID(raw_user), "task_id": UUID(raw_task)}
    material_id = UUID(raw_material)
    material = SqliteResearchMaterialRepository(session).get(
        material_id, user_id=scope["user_id"], task_id=scope["task_id"]
    )
    if material is None or not material.material_format.is_media:
        return None
    current = str(material.current_parse_id) if material.current_parse_id is not None else None
    if material.status is not MaterialStatus.PARSING or current != base_parse_id:
        return None
    profile = SqliteProfessionalMaterialRepository(session).get_profile(material_id, **scope)
    if profile is None or not profile.allows_model_processing(
        external=location is ProcessingLocation.EXTERNAL
    ):
        return None
    return material


def _validate_provider(key: str, location: ProcessingLocation) -> None:
    # The application must pass a stable configuration identity (not a vendor name or secret).
    if not key.strip() or len(key) > 128:
        raise ValueError("expected_provider_key must be nonblank and at most 128 characters")
    if not isinstance(location, ProcessingLocation):
        raise ValueError("processing_location must be explicit")


def _fresh_fence(parse_id: UUID, now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        jobs.c.parse_id == str(parse_id),
        jobs.c.available_at <= now,
        jobs.c.cancel_requested_at.is_(None),
        jobs.c.provider_task_id.is_(None),
        owned_transcription_slot(),
        func.typeof(jobs.c.lease_generation) == "integer",
        jobs.c.lease_generation >= 0,
        jobs.c.lease_generation < _MAX_GENERATION,
        or_(
            and_(jobs.c.phase == TranscriptionPhase.QUEUED, jobs.c.lease_expires_at.is_(None)),
            and_(
                jobs.c.phase == TranscriptionPhase.LEASED_BEFORE_SUBMIT,
                jobs.c.lease_generation > 0,
                jobs.c.lease_expires_at <= now,
            ),
        ),
    )


def _take_fresh_lease(
    session: Session,
    parse_id: UUID,
    now: datetime,
    expiry: datetime,
    fence: tuple[ColumnElement[bool], ...],
) -> TranscriptionJobLease | None:
    generation = session.scalar(
        update(jobs)
        .where(*fence)
        .values(
            phase=TranscriptionPhase.LEASED_BEFORE_SUBMIT,
            lease_generation=jobs.c.lease_generation + 1,
            lease_expires_at=expiry,
            updated_at=now,
        )
        .returning(jobs.c.lease_generation)
    )
    if generation is None:
        return None
    return TranscriptionJobLease(parse_id, generation, expiry.replace(tzinfo=UTC))


def _poll_fence(lease: TranscriptionPollLease, now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        *_lease_fence(lease.parse_id, lease.generation, now),
        jobs.c.phase == TranscriptionPhase.PROVIDER_PENDING,
        jobs.c.provider_key == lease.provider_key,
        jobs.c.provider_task_id == lease.provider_task_id,
        active_read_budget(now),
    )


def _submission_fence(
    intent: TranscriptionSubmissionIntent, now: datetime
) -> tuple[ColumnElement[bool], ...]:
    return (
        *_lease_fence(intent._lease.parse_id, intent._lease.generation, now),
        jobs.c.phase == TranscriptionPhase.SUBMISSION_UNCERTAIN,
        jobs.c.provider_key == intent._provider_key,
        jobs.c.provider_task_id.is_(None),
    )


def _pre_submit_fence(
    lease: TranscriptionJobLease, now: datetime
) -> tuple[ColumnElement[bool], ...]:
    return (
        *_lease_fence(lease.parse_id, lease.generation, now),
        jobs.c.phase == TranscriptionPhase.LEASED_BEFORE_SUBMIT,
        jobs.c.provider_task_id.is_(None),
    )


def _lease_fence(parse_id: UUID, generation: int, now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        jobs.c.parse_id == str(parse_id),
        func.typeof(jobs.c.lease_generation) == "integer",
        jobs.c.lease_generation == generation,
        jobs.c.lease_generation > 0,
        jobs.c.lease_expires_at > now,
        jobs.c.cancel_requested_at.is_(None),
        owned_transcription_slot(),
    )


def _sqlite_utc(timestamp: datetime) -> datetime:
    if timestamp.utcoffset() is None:
        raise ValueError("transcription job timestamps must have a UTC offset")
    # SQLite DateTime stores a wall time, so don't send a non-UTC wall time.
    return timestamp.astimezone(UTC).replace(tzinfo=None)


def _future_lease(now: datetime, expires_at: datetime) -> tuple[datetime, datetime]:
    now, expires_at = _sqlite_utc(now), _sqlite_utc(expires_at)
    if expires_at <= now:
        raise TranscriptionLeaseWindowElapsed("transcription lease must expire after now")
    return now, expires_at
