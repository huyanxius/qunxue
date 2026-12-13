"""Idempotent local cancellation for a scoped transcription job."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from sqlalchemy import and_, select, update
from sqlalchemy.orm import Session

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    PRE_EFFECT_CANCELLATION_RELEASED,
    READ_BUDGET_SUSPENDED,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_jobs as jobs,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_slots as slots,
)
from qunxue_api.modules.research_materials import MaterialFormat, MaterialStatus

_BEFORE_SUBMIT = ("queued", "leased_before_submit")
_AFTER_INTENT = ("submission_uncertain", "provider_pending", READ_BUDGET_SUSPENDED)
_MEDIA_FORMATS = tuple(item.value for item in MaterialFormat if item.is_media)
_CANCELLATION_REASON = "transcription_cancelled_locally"


class TranscriptionCancellationState(StrEnum):
    BEFORE_SUBMIT = "cancelled_before_submit"
    RELEASED_BEFORE_SUBMIT = PRE_EFFECT_CANCELLATION_RELEASED
    REMOTE_UNRESOLVED = "cancelled_remote_unresolved"


@dataclass(frozen=True, slots=True)
class TranscriptionCancellationReceipt:
    parse_id: UUID
    state: TranscriptionCancellationState
    requested_at: datetime
    changed: bool


class SqliteTranscriptionCancellationRepository:
    """Close local claims and result writes, without asking the provider to stop.

    Cancellation restores the old material state only before submit and with
    an explicit ownership slot. Legacy PARSING and old jobs stay fail-closed;
    neither a timestamp nor the base snapshot alone proves ownership.
    REMOTE_UNRESOLVED still blocks new automatic admission.
    """

    def __init__(self, database: Database, *, clock: Callable[[], datetime]) -> None:
        self._database = database
        self._clock = clock

    def cancel(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        parse_id: UUID,
        expired_submission: tuple[int, str] | None = None,
    ) -> TranscriptionCancellationReceipt | None:
        """Atomically record and settle local cancellation; a completed job wins first."""
        if self._database.engine.dialect.name != "sqlite":
            raise ValueError("transcription cancellation requires SQLite write locking")
        request = ResearchMaterialReparseRequestRow
        material = ResearchMaterialRow
        with self._database.session(immediate=True) as session:
            # An automatic stop can settle only an expired, never-submitted generation.
            # A fresh lease, another scope or a just-committed intent must beat the scan.
            conditions = ()
            if expired_submission is not None:
                generation, provider_key = expired_submission
                cutoff = self._clock()
                if cutoff.utcoffset() is None:
                    raise ValueError("transcription job timestamps must have a UTC offset")
                conditions = (
                    jobs.c.phase == "leased_before_submit",
                    jobs.c.lease_generation == generation,
                    jobs.c.provider_key == provider_key,
                    jobs.c.provider_task_id.is_(None),
                    jobs.c.lease_expires_at <= cutoff.astimezone(UTC).replace(tzinfo=None),
                )
            row = session.execute(
                select(
                    jobs.c.phase,
                    jobs.c.provider_task_id.is_(None),
                    jobs.c.cancel_requested_at,
                    jobs.c.base_parse_id,
                )
                .select_from(jobs)
                .join(request, request.parse_id == jobs.c.parse_id)
                .join(
                    ResearchTaskRow,
                    and_(
                        ResearchTaskRow.task_id == request.task_id,
                        ResearchTaskRow.user_id == request.user_id,
                    ),
                )
                .join(
                    material,
                    and_(
                        material.material_id == request.material_id,
                        material.task_id == request.task_id,
                        material.user_id == request.user_id,
                    ),
                )
                .where(
                    jobs.c.parse_id == str(parse_id),
                    request.user_id == str(user_id),
                    request.task_id == str(task_id),
                    request.material_id == str(material_id),
                    material.status != MaterialStatus.DELETED.value,
                    material.material_format.in_(_MEDIA_FORMATS),
                    *conditions,
                )
            ).one_or_none()
            if row is None:
                return None
            phase, no_handle, requested_at, base_parse_id = row
            if phase in (
                TranscriptionCancellationState.BEFORE_SUBMIT,
                TranscriptionCancellationState.RELEASED_BEFORE_SUBMIT,
                TranscriptionCancellationState.REMOTE_UNRESOLVED,
            ):
                if requested_at is None or (
                    phase != TranscriptionCancellationState.REMOTE_UNRESOLVED and not no_handle
                ):
                    return None
                return TranscriptionCancellationReceipt(
                    parse_id,
                    TranscriptionCancellationState(phase),
                    requested_at.replace(tzinfo=UTC),
                    changed=False,
                )
            if phase not in (*_BEFORE_SUBMIT, *_AFTER_INTENT):
                return None
            state = (
                TranscriptionCancellationState.BEFORE_SUBMIT
                if phase in _BEFORE_SUBMIT and no_handle
                else TranscriptionCancellationState.REMOTE_UNRESOLVED
            )
            clock = self._clock()
            if clock.utcoffset() is None:
                raise ValueError("transcription job timestamps must have a UTC offset")
            now = clock.astimezone(UTC).replace(tzinfo=None)
            requested_at = now if requested_at is None else requested_at
            if state is TranscriptionCancellationState.BEFORE_SUBMIT and _restore_owned_material(
                session,
                user_id=user_id,
                task_id=task_id,
                material_id=material_id,
                parse_id=parse_id,
                base_parse_id=base_parse_id,
                now=now,
            ):
                state = TranscriptionCancellationState.RELEASED_BEFORE_SUBMIT
            updated = session.scalar(
                update(jobs)
                .where(jobs.c.parse_id == str(parse_id), jobs.c.phase == phase)
                .values(
                    phase=state.value,
                    cancel_requested_at=requested_at,
                    lease_expires_at=None,
                    updated_at=now,
                    error_code=(
                        _CANCELLATION_REASON
                        if expired_submission is None
                        else "transcription_source_attempts_exhausted"
                    ),
                )
                .returning(jobs.c.parse_id)
            )
            if updated is None:
                # Never commit a restored material without settling the job.
                raise RuntimeError("transcription cancellation lost its writer lock")
        return TranscriptionCancellationReceipt(
            parse_id, state, requested_at.replace(tzinfo=UTC), changed=True
        )


def _restore_owned_material(
    session: Session,
    *,
    user_id: UUID,
    task_id: UUID,
    material_id: UUID,
    parse_id: UUID,
    base_parse_id: str | None,
    now: datetime,
) -> bool:
    slot = session.execute(
        select(
            slots.c.prior_status, slots.c.prior_last_error_code, slots.c.prior_parse_version
        ).where(slots.c.material_id == str(material_id), slots.c.parse_id == str(parse_id))
    ).one_or_none()
    if slot is None:
        return False
    previous_status, previous_error, expected_version = slot
    material = ResearchMaterialRow
    restored = session.scalar(
        update(material)
        .where(
            material.material_id == str(material_id),
            material.task_id == str(task_id),
            material.user_id == str(user_id),
            material.status == MaterialStatus.PARSING.value,
            material.current_parse_id == base_parse_id,
            material.current_parse_version == expected_version,
            material.last_error_code.is_(None),
            material.deleted_at.is_(None),
        )
        .values(status=previous_status, last_error_code=previous_error, updated_at=now)
        .returning(material.material_id)
    )
    if restored is None:
        return False
    if (
        session.scalar(select(slots.c.parse_id).where(slots.c.material_id == str(material_id)))
        is not None
    ):
        raise RuntimeError("material state write did not invalidate transcription ownership")
    return True
