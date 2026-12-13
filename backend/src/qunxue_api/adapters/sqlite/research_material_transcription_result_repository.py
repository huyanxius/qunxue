"""Atomic finalization for a known transcription result."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TypedDict
from uuid import UUID

from sqlalchemy import and_, func, select, update
from sqlalchemy.sql.elements import ColumnElement

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialParseVersionRow,
    ResearchMaterialReparseRequestRow,
)
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_jobs as jobs,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_slots as slots,
)
from qunxue_api.adapters.sqlite.research_material_transcription_ownership import (
    owned_transcription_slot,
)
from qunxue_api.adapters.sqlite.research_material_transcription_read_budget import (
    active_read_budget,
)
from qunxue_api.modules.research_materials import (
    MaterialBlock,
    MaterialLocator,
    MaterialParseVersion,
    MaterialStatus,
)
from qunxue_api.modules.transcription import (
    ParsedTranscript,
    ProcessingLocation,
    TranscriptSource,
    valid_transcription_handle,
)

_TRANSCRIPT_SCHEMA = "transcript.v1"
_RESULT_EXPIRED = "transcription_result_expired"


@dataclass(frozen=True, slots=True)
class TranscriptionResultLease:
    parse_id: UUID
    generation: int
    provider_key: str
    provider_task_id: str
    processing_location: ProcessingLocation

    def __post_init__(self) -> None:
        if type(self.generation) is not int or not (0 < self.generation < 1 << 63):
            raise ValueError("invalid transcription lease generation")
        if not self.provider_key.strip() or len(self.provider_key) > 128:
            raise ValueError("invalid transcription provider key")
        if not valid_transcription_handle(self.provider_task_id):
            raise ValueError("invalid transcription provider task ID")
        if not isinstance(self.processing_location, ProcessingLocation):
            raise ValueError("transcription processing location must be explicit")


class _FenceClosed(Exception):
    """Roll back a tentative parse if the final compare-and-swap cannot commit."""


class SqliteTranscriptionResultRepository:
    """Consumes a verified result from the leased remote ID without fetching it.

    The caller binds the result bytes to the parse ID and remote handle.
    The exact owned slot is required and consumed inside the write transaction.
    """

    def __init__(self, database: Database, *, clock: Callable[[], datetime]) -> None:
        self._database = database
        self._clock = clock

    def apply_result(
        self,
        lease: TranscriptionResultLease,
        *,
        provider_name: str,
        parsed: ParsedTranscript,
    ) -> MaterialParseVersion | None:
        if not isinstance(parsed, ParsedTranscript):
            raise ValueError("a validated parsed transcript is required")
        return self._settle(lease, provider_name=provider_name, parsed=parsed)

    def mark_result_expired(
        self, lease: TranscriptionResultLease, *, provider_name: str
    ) -> MaterialParseVersion | None:
        """Settle documented expiry only if no usable durable result exists."""
        return self._settle(lease, provider_name=provider_name, parsed=None)

    def _settle(
        self,
        lease: TranscriptionResultLease,
        *,
        provider_name: str,
        parsed: ParsedTranscript | None,
    ) -> MaterialParseVersion | None:
        if self._database.engine.dialect.name != "sqlite":
            raise ValueError("transcription finalization requires SQLite write locking")
        request = ResearchMaterialReparseRequestRow
        versions = ResearchMaterialParseVersionRow
        try:
            with self._database.session(immediate=True) as session:
                now = _sqlite_utc(self._clock())
                row = session.execute(
                    select(
                        request.user_id, request.task_id, request.material_id, jobs.c.base_parse_id
                    )
                    .select_from(jobs)
                    .join(request, request.parse_id == jobs.c.parse_id)
                    .join(
                        ResearchTaskRow,
                        and_(
                            ResearchTaskRow.user_id == request.user_id,
                            ResearchTaskRow.task_id == request.task_id,
                        ),
                    )
                    .where(*_live_result_fence(lease, now), owned_transcription_slot())
                ).one_or_none()
                if row is None:
                    return None
                raw_user, raw_task, raw_material, base_parse_id = row
                scope = {"user_id": UUID(raw_user), "task_id": UUID(raw_task)}
                material_id = UUID(raw_material)
                materials = SqliteResearchMaterialRepository(session)
                material = materials.get(
                    material_id, user_id=scope["user_id"], task_id=scope["task_id"]
                )
                if (
                    material is None
                    or not material.material_format.is_media
                    or material.status is not MaterialStatus.PARSING
                    or _id_text(material.current_parse_id) != base_parse_id
                ):
                    return None
                profile = SqliteProfessionalMaterialRepository(session).get_profile(
                    material_id, **scope
                )
                if profile is None or not profile.allows_model_processing(
                    external=lease.processing_location is ProcessingLocation.EXTERNAL
                ):
                    return None
                if (
                    session.scalar(
                        select(versions.parse_id).where(versions.parse_id == str(lease.parse_id))
                    )
                    is not None
                ):
                    return None
                latest = session.scalar(
                    select(func.max(versions.version)).where(
                        versions.material_id == str(material_id)
                    )
                )
                version = _build_parse(
                    parsed,
                    parse_id=lease.parse_id,
                    material_id=material_id,
                    version=(latest or 0) + 1,
                    provider_name=provider_name,
                    now=now,
                )
                materials.save_parse(version)
                session.flush()
                # The owned slot was verified before the first write under this
                # same SQLite writer lock. The material UPDATE must consume it
                # through the schema trigger. No other writer can intervene.
                if (
                    session.scalar(
                        select(slots.c.parse_id).where(slots.c.material_id == str(material_id))
                    )
                    is not None
                ):
                    raise _FenceClosed
                # Recheck lease and phase after persistence. The spent slot is
                # deliberately not required again; rollback restores it, too.
                now = _sqlite_utc(self._clock())
                terminal = session.scalar(
                    update(jobs)
                    .where(*_live_result_fence(lease, now))
                    .values(
                        phase="succeeded" if parsed is not None else "failed",
                        lease_expires_at=None,
                        updated_at=now,
                        error_code=version.error_code,
                    )
                    .returning(jobs.c.parse_id)
                )
                if terminal is None:
                    raise _FenceClosed
        except _FenceClosed:
            return None
        return version


def _live_result_fence(
    lease: TranscriptionResultLease, now: datetime
) -> tuple[ColumnElement[bool], ...]:
    return (
        jobs.c.parse_id == str(lease.parse_id),
        jobs.c.phase == "provider_pending",
        func.typeof(jobs.c.lease_generation) == "integer",
        jobs.c.lease_generation == lease.generation,
        jobs.c.lease_expires_at > now,
        jobs.c.available_at <= now,
        jobs.c.cancel_requested_at.is_(None),
        jobs.c.provider_key == lease.provider_key,
        jobs.c.provider_task_id == lease.provider_task_id,
        active_read_budget(now),
    )


class _ParseFields(TypedDict):
    parse_id: UUID
    material_id: UUID
    version: int
    parser_name: str
    parser_version: str
    schema_version: str
    now: datetime


def _build_parse(
    parsed: ParsedTranscript | None,
    *,
    parse_id: UUID,
    material_id: UUID,
    version: int,
    provider_name: str,
    now: datetime,
) -> MaterialParseVersion:
    if not provider_name.strip():
        raise ValueError("transcription provider name is required")
    fields = _ParseFields(
        parse_id=parse_id,
        material_id=material_id,
        version=version,
        parser_name=provider_name,
        parser_version="1.0",
        schema_version=_TRANSCRIPT_SCHEMA,
        now=now,
    )
    if parsed is None:
        return MaterialParseVersion.failed(**fields, error_code=_RESULT_EXPIRED)
    return MaterialParseVersion.create(
        **fields,
        full_text="\n\n".join(
            f"{item.speaker}：{item.text}" if item.speaker else item.text
            for item in parsed.segments
        ),
        structured_document={
            "kind": "transcript",
            "source": TranscriptSource.AUTOMATIC.value,
            "source_format": parsed.source_format,
            "provider": provider_name,
            "created_from_version_id": None,
        },
        blocks=tuple(
            MaterialBlock.create(
                parse_id=parse_id,
                material_id=material_id,
                ordinal=item.ordinal,
                kind="transcript_segment",
                text=item.text,
                segment_id=item.segment_id,
                locator=MaterialLocator(
                    block_index=item.ordinal,
                    time_start_ms=item.start_ms,
                    time_end_ms=item.end_ms,
                    speaker=item.speaker,
                ),
            )
            for item in parsed.segments
        ),
    )


def _id_text(value: UUID | None) -> str | None:
    return str(value) if value is not None else None


def _sqlite_utc(timestamp: datetime) -> datetime:
    if timestamp.utcoffset() is None:
        raise ValueError("transcription job timestamps must have a UTC offset")
    return timestamp.astimezone(UTC).replace(tzinfo=None)
