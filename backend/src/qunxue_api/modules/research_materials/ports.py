"""Persistence ports for research materials."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol, runtime_checkable
from uuid import UUID

from qunxue_api.modules.research_materials.domain import (
    MaterialBlock,
    MaterialIngestionClaim,
    MaterialIngestionJob,
    MaterialKind,
    MaterialParseVersion,
    MaterialReparseRequest,
    MaterialStatus,
    ResearchMaterial,
    ResearchMaterialSearchResult,
)

type MaterialAnchorKey = tuple[UUID, UUID, str]


@dataclass(frozen=True, slots=True)
class MaterialAnchorSource:
    """Read projection of a scoped source status and an immutable segment."""

    material_status: MaterialStatus | None
    segment_content_hash: str | None
    segment_text: str | None


@dataclass(frozen=True, slots=True)
class MaterialListSource:
    """Metadata for the existing task-material list, without document bodies."""

    material: ResearchMaterial
    parse_id: UUID | None
    parse_version: int | None
    segment_count: int
    ingestion_job: MaterialIngestionJob | None


@dataclass(frozen=True, slots=True)
class MaterialListBoundary:
    """Last visible key in the descending task list."""

    created_at: datetime
    material_id: UUID


@dataclass(frozen=True, slots=True)
class MaterialBlobRef:
    """Expected immutable bytes of a material already authorized by the repository."""

    material_id: UUID
    size_bytes: int
    content_hash: str


class MaterialBlobStore(Protocol):
    """Read a verified inclusive byte interval, never a caller-supplied path."""

    def read(
        self,
        original: MaterialBlobRef,
        *,
        bounds: tuple[int, int],
        read_legacy: Callable[[int, int], bytes | None],
        legacy_revision: Callable[[], str] | None = None,
    ) -> bytes | None:
        """Read from the local copy or a scoped BLOB reader (offset, count).

        A lazy revision identifies a stable snapshot for reusing block proofs.
        Without it the old BLOB must be reverified on every read.
        """
        ...


@dataclass(frozen=True, slots=True)
class MaterialMediaRange:
    """A bounded window from an original media BLOB; None bounds mean unsatisfiable."""

    media_type: str
    total_bytes: int
    bounds: tuple[int, int] | None
    content: bytes


@runtime_checkable
class ResearchMaterialMediaRangeReader(Protocol):
    """Optional narrow read capability, not a replacement for original-file downloads."""

    def read_original_media_range(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        resolve_range: Callable[[int], tuple[int, int] | None],
    ) -> MaterialMediaRange | None: ...


@runtime_checkable
class ResearchMaterialRepository(Protocol):
    def create(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        filename: str,
        media_type: str | None,
        content: bytes,
        material_kind: MaterialKind = MaterialKind.OTHER,
        display_name: str | None = None,
        processing_policy_version: str = "1",
        now: datetime,
    ) -> ResearchMaterial: ...

    def get(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID, include_deleted: bool = False
    ) -> ResearchMaterial | None: ...

    def get_owned(self, material_id: UUID, *, user_id: UUID) -> ResearchMaterial | None: ...

    def list_owned(
        self, *, user_id: UUID, limit: int = 100, offset: int = 0
    ) -> tuple[ResearchMaterial, ...]: ...

    def list(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        include_deleted: bool = False,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[ResearchMaterial, ...]: ...

    def list_summary_sources(
        self, *, user_id: UUID, task_id: UUID
    ) -> tuple[MaterialListSource, ...]: ...

    def list_summary_page(
        self, *, user_id: UUID, task_id: UUID, limit: int, after: MaterialListBoundary | None
    ) -> tuple[tuple[MaterialListSource, ...], bool]: ...

    def get_original(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> bytes | None: ...

    def get_parse(
        self,
        material_id: UUID,
        parse_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> MaterialParseVersion | None: ...

    def list_parses(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> tuple[MaterialParseVersion, ...]: ...

    def get_segment(
        self,
        material_id: UUID,
        parse_id: UUID,
        segment_id: str,
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> MaterialBlock | None: ...

    def begin_reparse(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        parse_id: UUID,
        now: datetime,
        expected_current_version: int | None = None,
    ) -> ResearchMaterial | None: ...

    def reserve_reparse(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        parse_id: UUID,
        now: datetime,
    ) -> MaterialReparseRequest: ...

    def reserve_and_begin_transcription(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        parse_id: UUID,
        now: datetime,
        expected_current_version: int | None,
    ) -> MaterialReparseRequest: ...

    def save_parse(self, parsed: MaterialParseVersion) -> MaterialParseVersion: ...

    def delete(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        now: datetime,
    ) -> ResearchMaterial | None: ...

    def enqueue_ingestion(
        self,
        *,
        material: ResearchMaterial,
        parse_id: UUID,
        now: datetime,
        max_attempts: int = 3,
    ) -> MaterialIngestionJob: ...

    def get_ingestion(self, job_id: UUID) -> MaterialIngestionJob | None: ...

    def get_material_ingestion(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> MaterialIngestionJob | None: ...

    def claim_ingestion(
        self, job_id: UUID, *, now: datetime, lease_expires_at: datetime
    ) -> MaterialIngestionClaim | None: ...

    def complete_ingestion(
        self,
        job_id: UUID,
        *,
        expected_attempt_count: int,
        expected_parse_id: UUID,
        now: datetime,
    ) -> MaterialIngestionJob | None: ...

    def fail_ingestion(
        self,
        job_id: UUID,
        *,
        expected_attempt_count: int,
        expected_parse_id: UUID,
        error_code: str,
        retry_at: datetime | None,
        now: datetime,
    ) -> MaterialIngestionJob | None: ...

    def recoverable_ingestion_ids(
        self, *, now: datetime, limit: int | None = None
    ) -> tuple[UUID, ...]: ...


@runtime_checkable
class ResearchMaterialSearchRepository(Protocol):
    def search(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        query: str,
        material_ids: tuple[UUID, ...] = (),
        material_parse_ids: tuple[tuple[UUID, UUID], ...] = (),
        material_kind: MaterialKind | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> ResearchMaterialSearchResult: ...
