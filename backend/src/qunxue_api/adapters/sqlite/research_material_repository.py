"""SQLite persistence for task-scoped research materials."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    String,
    and_,
    column,
    delete,
    func,
    literal_column,
    or_,
    select,
    update,
    values,
)
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql import Subquery
from sqlalchemy.sql.elements import ColumnElement

from qunxue_api.adapters.model.material_access import track_material_access
from qunxue_api.adapters.sqlite.research_intake_model import MaterialIntakeRunRow, ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlobRow,
    ResearchMaterialBlockRow,
    ResearchMaterialIngestionJobRow,
    ResearchMaterialParseVersionRow,
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.modules.research_materials import (
    MaterialAnchorKey,
    MaterialAnchorSource,
    MaterialBlock,
    MaterialDeleted,
    MaterialFormat,
    MaterialIdempotencyConflict,
    MaterialIngestionClaim,
    MaterialIngestionClaimKind,
    MaterialIngestionJob,
    MaterialIngestionStatus,
    MaterialKind,
    MaterialListBoundary,
    MaterialListSource,
    MaterialMediaRange,
    MaterialNotFound,
    MaterialParseVersion,
    MaterialReparseRequest,
    MaterialStatus,
    MaterialVersionConflict,
    ResearchMaterial,
)

# Keep three bound parameters per tuple plus owner, task, and ready status below 999.
_ANALYSIS_ANCHOR_BATCH_SIZE = 200

# New video types use the same canonical formats that the upload path accepts.
_VIDEO_RANGE_MEDIA_TYPES = tuple(
    format_.canonical_media_type
    for format_ in MaterialFormat
    if format_.is_media and format_.canonical_media_type.startswith("video/")
)


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


class SqliteResearchMaterialRepository:
    """Repository with ownership predicates on every content read/write."""

    def __init__(self, session: Session) -> None:
        self._session = session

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
    ) -> ResearchMaterial:
        candidate = ResearchMaterial.create(
            user_id=user_id,
            task_id=task_id,
            idempotency_key=idempotency_key,
            original_filename=filename,
            media_type=media_type,
            content=content,
            material_kind=material_kind,
            display_name=display_name,
            processing_policy_version=processing_policy_version,
            now=now,
        )
        self._session.execute(
            insert(ResearchMaterialRow)
            .values(
                material_id=str(candidate.material_id),
                user_id=str(candidate.user_id),
                task_id=str(candidate.task_id),
                idempotency_key=candidate.idempotency_key,
                delete_idempotency_key=None,
                original_filename=candidate.original_filename,
                display_name=candidate.display_name,
                media_type=candidate.media_type,
                material_format=candidate.material_format.value,
                material_kind=candidate.material_kind.value,
                size_bytes=candidate.size_bytes,
                content_hash=candidate.content_hash,
                status=candidate.status.value,
                current_parse_id=None,
                current_parse_version=None,
                processing_policy_version=candidate.processing_policy_version,
                last_error_code=None,
                created_at=candidate.created_at,
                updated_at=candidate.updated_at,
                deleted_at=None,
            )
            .on_conflict_do_nothing(
                index_elements=["user_id", "task_id", "idempotency_key"]
            )
        )
        winner = self._session.scalar(
            select(ResearchMaterialRow).where(
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.task_id == str(task_id),
                ResearchMaterialRow.idempotency_key == idempotency_key,
            )
        )
        if winner is None:
            raise RuntimeError("research material insert did not return a persisted row")
        if (
            winner.content_hash != candidate.content_hash
            or winner.original_filename != candidate.original_filename
            or winner.media_type != candidate.media_type
            or winner.display_name != candidate.display_name
            or winner.material_kind != candidate.material_kind.value
            or winner.processing_policy_version != candidate.processing_policy_version
        ):
            raise MaterialIdempotencyConflict(
                "idempotency key was already used for different material"
            )
        if winner.material_id == str(candidate.material_id):
            self._session.execute(
                insert(ResearchMaterialBlobRow)
                .values(
                    material_id=str(candidate.material_id),
                    content_hash=candidate.content_hash,
                    size_bytes=candidate.size_bytes,
                    content=content,
                )
                .on_conflict_do_nothing(index_elements=["material_id"])
            )
        return self._to_domain(winner)

    def get(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        include_deleted: bool = False,
    ) -> ResearchMaterial | None:
        query = select(ResearchMaterialRow).where(
            ResearchMaterialRow.material_id == str(material_id),
            ResearchMaterialRow.user_id == str(user_id),
            ResearchMaterialRow.task_id == str(task_id),
        )
        if not include_deleted:
            query = query.where(ResearchMaterialRow.status != MaterialStatus.DELETED.value)
        return self._to_domain(self._session.scalar(query))

    def get_owned(self, material_id: UUID, *, user_id: UUID) -> ResearchMaterial | None:
        return self._to_domain(
            self._session.scalar(
                select(ResearchMaterialRow).where(
                    ResearchMaterialRow.material_id == str(material_id),
                    ResearchMaterialRow.user_id == str(user_id),
                    ResearchMaterialRow.status != MaterialStatus.DELETED.value,
                )
            )
        )

    def list_owned(
        self, *, user_id: UUID, limit: int = 100, offset: int = 0
    ) -> tuple[ResearchMaterial, ...]:
        rows = self._session.scalars(
            select(ResearchMaterialRow)
            .where(
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.status != MaterialStatus.DELETED.value,
            )
            .order_by(ResearchMaterialRow.created_at.desc(), ResearchMaterialRow.material_id.desc())
            .limit(limit)
            .offset(offset)
        )
        return tuple(self._to_domain(row) for row in rows)

    def is_external_model_processable(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> bool:
        """Read the current authorization for an owned, non-deleted source."""

        def check() -> bool:
            with Session(bind=self._session.get_bind()) as session:
                return SqliteResearchMaterialRepository(session)._external_model_permission(
                    material_id, user_id=user_id, task_id=task_id
                )

        if not self._external_model_permission(material_id, user_id=user_id, task_id=task_id):
            return False
        track_material_access(material_id, user_id=user_id, task_id=task_id, check=check)
        return True

    def _external_model_permission(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> bool:
        from qunxue_api.adapters.sqlite.professional_material_repository import (
            SqliteProfessionalMaterialRepository,
        )

        if self.get(material_id, user_id=user_id, task_id=task_id) is None:
            return False
        profile = SqliteProfessionalMaterialRepository(self._session).get_profile(
            material_id,
            user_id=user_id,
            task_id=task_id,
        )
        return profile is not None and profile.allows_external_model_processing

    def has_owned_materials(self, *, user_id: UUID) -> bool:
        # A deleted source can still have derivatives in old turns and documents.
        materials = select(ResearchMaterialRow.material_id).where(
            ResearchMaterialRow.user_id == str(user_id)
        )
        legacy_intakes = select(MaterialIntakeRunRow.run_id).join(
            ResearchTaskRow, ResearchTaskRow.task_id == MaterialIntakeRunRow.task_id
        ).where(ResearchTaskRow.user_id == str(user_id))
        return self._session.scalar(materials.union_all(legacy_intakes).limit(1)) is not None

    def list(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        include_deleted: bool = False,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[ResearchMaterial, ...]:
        if limit < 1 or limit > 500:
            raise ValueError("limit must be between 1 and 500")
        if offset < 0:
            raise ValueError("offset must be non-negative")
        query = (
            select(ResearchMaterialRow)
            .where(
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.task_id == str(task_id),
            )
            .order_by(ResearchMaterialRow.created_at.desc(), ResearchMaterialRow.material_id.desc())
            .limit(limit)
            .offset(offset)
        )
        if not include_deleted:
            query = query.where(ResearchMaterialRow.status != MaterialStatus.DELETED.value)
        return tuple(self._to_domain(row) for row in self._session.scalars(query))

    def list_summary_sources(
        self, *, user_id: UUID, task_id: UUID
    ) -> tuple[MaterialListSource, ...]:
        material = ResearchMaterialRow
        page = (
            select(material)
            .where(*self._summary_scope(user_id, task_id))
            .order_by(material.created_at.desc(), material.material_id.desc())
            .limit(100)
            .subquery()
        )
        sources, _ = self._read_summary_page(page, has_more=None)
        return sources

    def list_summary_page(
        self, *, user_id: UUID, task_id: UUID, limit: int, after: MaterialListBoundary | None
    ) -> tuple[tuple[MaterialListSource, ...], bool]:
        if not 1 <= limit <= 100:
            raise ValueError("page limit must be between 1 and 100")
        material = ResearchMaterialRow
        query = select(material.material_id, material.created_at).where(
            *self._summary_scope(user_id, task_id)
        )
        if after is not None:
            # SQLite's stored values are naive UTC. Preserve microsecond equality.
            created_at = _utc(after.created_at).replace(tzinfo=None)
            query = query.where(
                or_(
                    material.created_at < created_at,
                    and_(
                        material.created_at == created_at,
                        material.material_id < str(after.material_id),
                    ),
                )
            )
        keys = (
            query.order_by(material.created_at.desc(), material.material_id.desc())
            .limit(limit + 1)
            .cte("bounded_material_keys")
        )
        visible_ids = (
            select(keys.c.material_id)
            .order_by(keys.c.created_at.desc(), keys.c.material_id.desc())
            .limit(limit)
        )
        # The probe row is never decoded or joined to a parse, blocks or ingestion.
        # Project visible rows and the probe flag atomically in one read statement.
        page = select(material).where(material.material_id.in_(visible_ids)).subquery()
        has_more = select(func.count()).select_from(keys).scalar_subquery() > limit
        return self._read_summary_page(page, has_more=has_more)

    @staticmethod
    def _summary_scope(user_id: UUID, task_id: UUID) -> tuple[ColumnElement[bool], ...]:
        material = ResearchMaterialRow
        return (
            material.user_id == str(user_id),
            material.task_id == str(task_id),
            material.status != MaterialStatus.DELETED.value,
        )

    def _read_summary_page(
        self, page: Subquery, *, has_more: ColumnElement[bool] | None
    ) -> tuple[tuple[MaterialListSource, ...], bool]:
        material = aliased(ResearchMaterialRow, page)
        parse = ResearchMaterialParseVersionRow
        job = ResearchMaterialIngestionJobRow
        segment_count = (
            select(func.count())
            .where(ResearchMaterialBlockRow.parse_id == parse.parse_id)
            .correlate(parse)
            .scalar_subquery()
        )
        # Match get_material_ingestion: the latest scoped job need not target the current parse.
        latest_job_id = (
            select(job.job_id)
            .where(
                job.material_id == material.material_id,
                job.user_id == material.user_id,
                job.task_id == material.task_id,
            )
            .order_by(job.created_at.desc())
            .limit(1)
            .correlate(material)
            .scalar_subquery()
        )
        query = (
            select(material, parse.parse_id, parse.version, segment_count, job)
            .outerjoin(
                parse,
                and_(
                    parse.parse_id == material.current_parse_id,
                    parse.material_id == material.material_id,
                ),
            )
            .outerjoin(job, job.job_id == latest_job_id)
            .order_by(material.created_at.desc(), material.material_id.desc())
        )
        if has_more is not None:
            query = query.add_columns(has_more)
        sources = []
        more = False
        for material_row, parse_id, version, count, ingestion_row, *probe in self._session.execute(
            query
        ):
            more = bool(probe and probe[0])
            item = self._to_domain(material_row)
            assert item is not None
            sources.append(
                MaterialListSource(
                    material=item,
                    parse_id=UUID(parse_id) if parse_id else None,
                    parse_version=version,
                    segment_count=count,
                    ingestion_job=self._to_ingestion(ingestion_row),
                )
            )
        return tuple(sources), more

    def get_original(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> bytes | None:
        owned = self.get(material_id, user_id=user_id, task_id=task_id)
        if owned is None:
            return None
        row = self._session.scalar(
            select(ResearchMaterialBlobRow).where(
                ResearchMaterialBlobRow.material_id == str(material_id)
            )
        )
        return bytes(row.content) if row is not None else None

    def read_original_media_range(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        resolve_range: Callable[[int], tuple[int, int] | None],
    ) -> MaterialMediaRange | None:
        bind = self._session.get_bind()
        if not isinstance(bind, Engine) or bind.dialect.name != "sqlite":
            return None

        # A second lease is not independently owned for a memory SQLite pool.
        database = bind.url.database or ""
        if (
            not database
            or database == ":memory:"
            or database.startswith("file::memory:")
            or bind.url.query.get("mode") == "memory"
        ):
            return None

        # Close this read connection before returning any bytes to HTTP. A
        # deferred SQLite transaction pins row ownership and rowid together.
        with bind.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            row = connection.execute(
                select(
                    literal_column("research_material_blobs.rowid"),
                    ResearchMaterialRow.media_type,
                )
                .select_from(ResearchMaterialBlobRow)
                .join(
                    ResearchMaterialRow,
                    ResearchMaterialRow.material_id == ResearchMaterialBlobRow.material_id,
                )
                .join(ResearchTaskRow, ResearchTaskRow.task_id == ResearchMaterialRow.task_id)
                .where(
                    ResearchMaterialRow.material_id == str(material_id),
                    ResearchMaterialRow.user_id == str(user_id),
                    ResearchMaterialRow.task_id == str(task_id),
                    ResearchTaskRow.user_id == str(user_id),
                    ResearchMaterialRow.status != MaterialStatus.DELETED.value,
                    or_(
                        # Preserve seeking for legacy audio MIME types as before.
                        func.substr(ResearchMaterialRow.media_type, 1, 6) == "audio/",
                        ResearchMaterialRow.media_type.in_(_VIDEO_RANGE_MEDIA_TYPES),
                    ),
                )
            ).one_or_none()
            if row is None:
                return None
            rowid, media_type = row
            driver = connection.connection.driver_connection
            with driver.blobopen(
                ResearchMaterialBlobRow.__tablename__, "content", rowid, readonly=True
            ) as blob:
                total = len(blob)
                bounds = resolve_range(total)
                if bounds is None:
                    return MaterialMediaRange(media_type, total, None, b"")
                start, end = bounds
                blob.seek(start)
                return MaterialMediaRange(media_type, total, bounds, blob.read(end - start + 1))

    def get_parse(
        self,
        material_id: UUID,
        parse_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> MaterialParseVersion | None:
        if self.get(material_id, user_id=user_id, task_id=task_id) is None:
            return None
        row = self._session.scalar(
            select(ResearchMaterialParseVersionRow).where(
                ResearchMaterialParseVersionRow.material_id == str(material_id),
                ResearchMaterialParseVersionRow.parse_id == str(parse_id),
            )
        )
        return self._to_parse(row)

    def list_parses(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> tuple[MaterialParseVersion, ...]:
        if self.get(material_id, user_id=user_id, task_id=task_id) is None:
            return ()
        rows = self._session.scalars(
            select(ResearchMaterialParseVersionRow)
            .where(ResearchMaterialParseVersionRow.material_id == str(material_id))
            .order_by(ResearchMaterialParseVersionRow.version.desc())
        )
        return tuple(parsed for row in rows if (parsed := self._to_parse(row)) is not None)

    def get_segment(
        self,
        material_id: UUID,
        parse_id: UUID,
        segment_id: str,
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> MaterialBlock | None:
        if self.get(material_id, user_id=user_id, task_id=task_id) is None:
            return None
        row = self._session.scalar(
            select(ResearchMaterialBlockRow).where(
                ResearchMaterialBlockRow.material_id == str(material_id),
                ResearchMaterialBlockRow.parse_id == str(parse_id),
                ResearchMaterialBlockRow.segment_id == segment_id,
            )
        )
        return self._to_block(row)

    def read_analysis_anchor_sources(
        self,
        anchors: tuple[MaterialAnchorKey, ...],
        *,
        user_id: UUID,
        task_id: UUID,
    ) -> dict[MaterialAnchorKey, MaterialAnchorSource]:
        keys = tuple(dict.fromkeys(anchors))
        result: dict[MaterialAnchorKey, MaterialAnchorSource] = {}
        for offset in range(0, len(keys), _ANALYSIS_ANCHOR_BATCH_SIZE):
            batch = keys[offset : offset + _ANALYSIS_ANCHOR_BATCH_SIZE]
            requested = (
                values(
                    column("material_id", String),
                    column("parse_id", String),
                    column("segment_id", String),
                )
                .data(
                    [
                        (str(material_id), str(parse_id), segment_id)
                        for material_id, parse_id, segment_id in batch
                    ]
                )
                .cte("requested_analysis_anchors")
            )
            # Resolve origin status and the exact stored block in the same read.
            rows = self._session.execute(
                select(
                    requested.c.material_id,
                    requested.c.parse_id,
                    requested.c.segment_id,
                    ResearchMaterialRow.status,
                    ResearchMaterialBlockRow.content_hash,
                    ResearchMaterialBlockRow.text,
                )
                .select_from(requested)
                .outerjoin(
                    ResearchMaterialRow,
                    and_(
                        ResearchMaterialRow.material_id == requested.c.material_id,
                        ResearchMaterialRow.user_id == str(user_id),
                        ResearchMaterialRow.task_id == str(task_id),
                    ),
                )
                .outerjoin(
                    ResearchMaterialBlockRow,
                    and_(
                        ResearchMaterialRow.status == MaterialStatus.READY.value,
                        ResearchMaterialBlockRow.material_id == ResearchMaterialRow.material_id,
                        ResearchMaterialBlockRow.parse_id == requested.c.parse_id,
                        ResearchMaterialBlockRow.segment_id == requested.c.segment_id,
                    ),
                )
            )
            for material_id, parse_id, segment_id, status, content_hash, text in rows:
                result[(UUID(material_id), UUID(parse_id), segment_id)] = MaterialAnchorSource(
                    material_status=MaterialStatus(status) if status is not None else None,
                    segment_content_hash=content_hash,
                    segment_text=text,
                )
        return result

    def begin_reparse(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        parse_id: UUID,
        now: datetime,
        expected_current_version: int | None = None,
    ) -> ResearchMaterial | None:
        material = self.get(material_id, user_id=user_id, task_id=task_id)
        if material is None:
            return None
        if material.status is MaterialStatus.DELETED:
            raise MaterialDeleted("deleted material cannot be reparsed")
        if (
            expected_current_version is not None
            and material.current_parse_version != expected_current_version
        ):
            raise MaterialVersionConflict("material changed before reparse started")
        updated = material.begin_reparse(parse_id=parse_id, now=now)
        result = self._session.execute(
            update(ResearchMaterialRow)
            .where(
                ResearchMaterialRow.material_id == str(material_id),
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.task_id == str(task_id),
                ResearchMaterialRow.status == material.status.value,
                ResearchMaterialRow.current_parse_version
                == material.current_parse_version,
            )
            .values(
                status=updated.status.value,
                updated_at=updated.updated_at,
                last_error_code=None,
            )
        )
        if result.rowcount != 1:
            raise MaterialVersionConflict("material changed before reparse started")
        return updated

    def reserve_reparse(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        parse_id: UUID,
        now: datetime,
    ) -> MaterialReparseRequest:
        """Atomically bind a retry key to one material and immutable parse ID."""

        normalized_key = idempotency_key.strip()
        if not normalized_key:
            raise ValueError("idempotency_key is required")
        self._session.execute(
            insert(ResearchMaterialReparseRequestRow)
            .values(
                user_id=str(user_id),
                task_id=str(task_id),
                idempotency_key=normalized_key,
                material_id=str(material_id),
                parse_id=str(parse_id),
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=["user_id", "task_id", "idempotency_key"]
            )
        )
        winner = self._session.scalar(
            select(ResearchMaterialReparseRequestRow).where(
                ResearchMaterialReparseRequestRow.user_id == str(user_id),
                ResearchMaterialReparseRequestRow.task_id == str(task_id),
                ResearchMaterialReparseRequestRow.idempotency_key == normalized_key,
            )
        )
        if winner is None:
            raise RuntimeError("reparse request reservation was not persisted")
        if winner.material_id != str(material_id):
            raise MaterialIdempotencyConflict(
                "idempotency key was already used to reparse another material"
            )
        return MaterialReparseRequest(
            material_id=UUID(winner.material_id),
            parse_id=UUID(winner.parse_id),
            idempotency_key=winner.idempotency_key,
            created_at=_utc(winner.created_at),
        )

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
    ) -> MaterialReparseRequest:
        # In sqlite3 legacy mode a SELECT does not BEGIN. A standalone SAVEPOINT
        # would commit on RELEASE before the application commits admission.
        connection = self._session.connection()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        with self._session.begin_nested():
            request = self.reserve_reparse(
                material_id, user_id=user_id, task_id=task_id,
                idempotency_key=idempotency_key, parse_id=parse_id, now=now,
            )
            if request.parse_id == parse_id:
                material = self.begin_reparse(
                    material_id, user_id=user_id, task_id=task_id,
                    parse_id=parse_id, now=now, expected_current_version=expected_current_version,
                )
                if material is None:
                    raise MaterialNotFound(str(material_id))
            return request

    def save_parse(self, parsed: MaterialParseVersion) -> MaterialParseVersion:
        material_row = self._session.scalar(
            select(ResearchMaterialRow).where(
                ResearchMaterialRow.material_id == str(parsed.material_id)
            )
        )
        if material_row is None:
            raise MaterialVersionConflict("material does not exist")
        material = self._to_domain(material_row)
        if material.status is MaterialStatus.DELETED:
            raise MaterialDeleted("deleted material cannot accept a parse")
        existing = self._session.scalar(
            select(ResearchMaterialParseVersionRow).where(
                ResearchMaterialParseVersionRow.material_id == str(parsed.material_id),
                ResearchMaterialParseVersionRow.version == parsed.version,
            )
        )
        if existing is not None:
            persisted = self._to_parse(existing)
            if persisted == parsed:
                return parsed
            raise MaterialVersionConflict("parse version already contains different content")

        latest_version = self._session.scalar(
            select(ResearchMaterialParseVersionRow.version)
            .where(ResearchMaterialParseVersionRow.material_id == str(parsed.material_id))
            .order_by(ResearchMaterialParseVersionRow.version.desc())
            .limit(1)
        )
        expected = int(latest_version or 0) + 1
        if parsed.version != expected:
            raise MaterialVersionConflict(
                f"expected parse version {expected}, got {parsed.version}"
            )
        if parsed.status is MaterialStatus.READY:
            updated = material.record_parse_success(parsed)
        elif parsed.status is MaterialStatus.FAILED:
            updated = material.fail_parse(
                parse_id=parsed.parse_id,
                error_code=parsed.error_code or "parse_failed",
                now=parsed.completed_at or parsed.created_at,
            )
        else:
            raise MaterialVersionConflict("parse status must be ready or failed")

        self._session.add(
            ResearchMaterialParseVersionRow(
                parse_id=str(parsed.parse_id),
                material_id=str(parsed.material_id),
                version=parsed.version,
                parser_name=parsed.parser_name,
                parser_version=parsed.parser_version,
                schema_version=parsed.schema_version,
                status=parsed.status.value,
                full_text=parsed.full_text,
                structured_document=parsed.structured_document,
                content_hash=parsed.content_hash,
                error_code=parsed.error_code,
                created_at=parsed.created_at,
                completed_at=parsed.completed_at,
            )
        )
        # As with the raw BLOB, source blocks have no ORM relationship to the
        # immutable parse row. Persist the parent before its FK-bound blocks.
        self._session.flush()
        for block in parsed.blocks:
            self._session.add(
                ResearchMaterialBlockRow(
                    parse_id=str(block.parse_id),
                    segment_id=block.segment_id,
                    material_id=str(block.material_id),
                    ordinal=block.ordinal,
                    kind=block.kind,
                    text=block.text,
                    content_hash=block.content_hash,
                    locator=block.locator.as_dict(),
                )
            )
        self._session.execute(
            update(ResearchMaterialRow)
            .where(ResearchMaterialRow.material_id == str(parsed.material_id))
            .values(
                status=updated.status.value,
                current_parse_id=(
                    str(updated.current_parse_id) if updated.current_parse_id is not None else None
                ),
                current_parse_version=updated.current_parse_version,
                updated_at=updated.updated_at,
                last_error_code=updated.last_error_code,
            )
        )
        return parsed

    def enqueue_ingestion(
        self,
        *,
        material: ResearchMaterial,
        parse_id: UUID,
        now: datetime,
        max_attempts: int = 3,
    ) -> MaterialIngestionJob:
        if max_attempts < 1:
            raise ValueError("max_attempts must be positive")
        job_id = uuid4()
        self._session.execute(
            insert(ResearchMaterialIngestionJobRow)
            .values(
                job_id=str(job_id),
                material_id=str(material.material_id),
                user_id=str(material.user_id),
                task_id=str(material.task_id),
                parse_id=str(parse_id),
                ingestion_status=MaterialIngestionStatus.QUEUED.value,
                attempt_count=0,
                max_attempts=max_attempts,
                available_at=now,
                lease_expires_at=None,
                error_code=None,
                created_at=now,
                updated_at=now,
                completed_at=None,
            )
            .on_conflict_do_nothing(index_elements=["material_id", "parse_id"])
        )
        row = self._session.scalar(
            select(ResearchMaterialIngestionJobRow).where(
                ResearchMaterialIngestionJobRow.material_id == str(material.material_id),
                ResearchMaterialIngestionJobRow.parse_id == str(parse_id),
            )
        )
        if row is None:
            raise RuntimeError("material ingestion job was not persisted")
        return self._to_ingestion(row)

    def get_ingestion(self, job_id: UUID) -> MaterialIngestionJob | None:
        return self._to_ingestion(
            self._session.scalar(
                select(ResearchMaterialIngestionJobRow).where(
                    ResearchMaterialIngestionJobRow.job_id == str(job_id)
                )
            )
        )

    def get_material_ingestion(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> MaterialIngestionJob | None:
        row = self._session.scalar(
            select(ResearchMaterialIngestionJobRow)
            .where(
                ResearchMaterialIngestionJobRow.material_id == str(material_id),
                ResearchMaterialIngestionJobRow.user_id == str(user_id),
                ResearchMaterialIngestionJobRow.task_id == str(task_id),
            )
            .order_by(ResearchMaterialIngestionJobRow.created_at.desc())
            .limit(1)
        )
        return self._to_ingestion(row)

    def claim_ingestion(
        self, job_id: UUID, *, now: datetime, lease_expires_at: datetime
    ) -> MaterialIngestionClaim | None:
        row = self._session.scalar(
            select(ResearchMaterialIngestionJobRow).where(
                ResearchMaterialIngestionJobRow.job_id == str(job_id)
            )
        )
        if row is None:
            return None
        status = MaterialIngestionStatus(row.ingestion_status)
        available_at = _utc(row.available_at)
        prior_lease = _utc(row.lease_expires_at) if row.lease_expires_at is not None else None
        available = available_at <= _utc(now)
        stale = prior_lease is not None and prior_lease <= _utc(now)
        queued_or_failed = status is MaterialIngestionStatus.QUEUED or (
            status is MaterialIngestionStatus.FAILED and row.completed_at is None
        )
        if not (
            (queued_or_failed and available)
            or (status is MaterialIngestionStatus.PROCESSING and stale)
        ):
            return None
        if row.attempt_count >= row.max_attempts:
            if status is MaterialIngestionStatus.PROCESSING and prior_lease is not None:
                # A lost final attempt must become terminal without creating another parse.
                failed = self.fail_ingestion(
                    job_id,
                    expected_attempt_count=row.attempt_count,
                    expected_parse_id=UUID(row.parse_id),
                    error_code="ingestion_worker_error",
                    retry_at=None,
                    now=now,
                )
                if failed is not None:
                    return MaterialIngestionClaim(
                        failed, MaterialIngestionClaimKind.EXPIRED_FINAL, prior_lease
                    )
            return None
        if status is MaterialIngestionStatus.PROCESSING and prior_lease is not None:
            kind, eligible_at = MaterialIngestionClaimKind.EXPIRED_LEASE, prior_lease
        elif status is MaterialIngestionStatus.FAILED:
            kind, eligible_at = MaterialIngestionClaimKind.DEFERRED_RETRY, available_at
        else:
            kind, eligible_at = MaterialIngestionClaimKind.INITIAL, available_at
        next_parse_id = str(uuid4()) if row.attempt_count else row.parse_id
        result = self._session.execute(
            update(ResearchMaterialIngestionJobRow)
            .where(
                ResearchMaterialIngestionJobRow.job_id == str(job_id),
                ResearchMaterialIngestionJobRow.ingestion_status == status.value,
                ResearchMaterialIngestionJobRow.attempt_count == row.attempt_count,
            )
            .values(
                ingestion_status=MaterialIngestionStatus.PROCESSING.value,
                attempt_count=row.attempt_count + 1,
                parse_id=next_parse_id,
                lease_expires_at=lease_expires_at,
                error_code=None,
                updated_at=now,
                completed_at=None,
            )
        )
        if result.rowcount != 1:
            return None
        job = self.get_ingestion(job_id)
        if job is None:
            return None
        return MaterialIngestionClaim(job, kind, eligible_at)

    def complete_ingestion(
        self,
        job_id: UUID,
        *,
        expected_attempt_count: int,
        expected_parse_id: UUID,
        now: datetime,
    ) -> MaterialIngestionJob | None:
        result = self._session.execute(
            update(ResearchMaterialIngestionJobRow)
            .where(
                ResearchMaterialIngestionJobRow.job_id == str(job_id),
                ResearchMaterialIngestionJobRow.ingestion_status
                == MaterialIngestionStatus.PROCESSING.value,
                ResearchMaterialIngestionJobRow.attempt_count == expected_attempt_count,
                ResearchMaterialIngestionJobRow.parse_id == str(expected_parse_id),
            )
            .values(
                ingestion_status=MaterialIngestionStatus.READY.value,
                lease_expires_at=None,
                error_code=None,
                updated_at=now,
                completed_at=now,
            )
        )
        if result.rowcount != 1:
            return None
        job = self.get_ingestion(job_id)
        if job is None:
            raise RuntimeError("completed ingestion job disappeared")
        return job

    def fail_ingestion(
        self,
        job_id: UUID,
        *,
        expected_attempt_count: int,
        expected_parse_id: UUID,
        error_code: str,
        retry_at: datetime | None,
        now: datetime,
    ) -> MaterialIngestionJob | None:
        result = self._session.execute(
            update(ResearchMaterialIngestionJobRow)
            .where(
                ResearchMaterialIngestionJobRow.job_id == str(job_id),
                ResearchMaterialIngestionJobRow.ingestion_status
                == MaterialIngestionStatus.PROCESSING.value,
                ResearchMaterialIngestionJobRow.attempt_count == expected_attempt_count,
                ResearchMaterialIngestionJobRow.parse_id == str(expected_parse_id),
            )
            .values(
                ingestion_status=MaterialIngestionStatus.FAILED.value,
                available_at=retry_at or now,
                lease_expires_at=None,
                error_code=error_code,
                updated_at=now,
                completed_at=None if retry_at is not None else now,
            )
        )
        if result.rowcount != 1:
            return None
        job = self.get_ingestion(job_id)
        if job is None:
            raise RuntimeError("failed ingestion job disappeared")
        return job

    def recoverable_ingestion_ids(
        self, *, now: datetime, limit: int | None = None
    ) -> tuple[UUID, ...]:
        job = ResearchMaterialIngestionJobRow
        job_ids = self._session.scalars(
            select(job.job_id)
            .where(
                or_(
                    and_(
                        job.attempt_count < job.max_attempts,
                        job.available_at <= now,
                        or_(
                            job.ingestion_status == MaterialIngestionStatus.QUEUED.value,
                            and_(
                                job.ingestion_status == MaterialIngestionStatus.FAILED.value,
                                job.completed_at.is_(None),
                            ),
                        ),
                    ),
                    and_(
                        job.ingestion_status == MaterialIngestionStatus.PROCESSING.value,
                        job.lease_expires_at <= now,
                    ),
                ),
            )
            .order_by(job.created_at)
            .limit(limit)
        )
        return tuple(UUID(job_id) for job_id in job_ids)

    def delete(
        self,
        material_id: UUID,
        *,
        user_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        now: datetime,
    ) -> ResearchMaterial | None:
        replay = self._session.scalar(
            select(ResearchMaterialRow).where(
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.task_id == str(task_id),
                ResearchMaterialRow.delete_idempotency_key == idempotency_key,
            )
        )
        if replay is not None:
            if replay.material_id != str(material_id):
                raise MaterialIdempotencyConflict(
                    "idempotency key was already used to delete another material"
                )
            return self._to_domain(replay)
        row = self._session.scalar(
            select(ResearchMaterialRow).where(
                ResearchMaterialRow.material_id == str(material_id),
                ResearchMaterialRow.user_id == str(user_id),
                ResearchMaterialRow.task_id == str(task_id),
            )
        )
        if row is None or row.status == MaterialStatus.DELETED.value:
            return None
        material = self._to_domain(row)
        assert material is not None
        deleted = material.delete(now=now)
        try:
            self._session.execute(
                update(ResearchMaterialRow)
                .where(
                    ResearchMaterialRow.material_id == str(material_id),
                    ResearchMaterialRow.user_id == str(user_id),
                    ResearchMaterialRow.task_id == str(task_id),
                    ResearchMaterialRow.status != MaterialStatus.DELETED.value,
                    ResearchMaterialRow.delete_idempotency_key.is_(None),
                )
                .values(
                    status=deleted.status.value,
                    current_parse_id=None,
                    current_parse_version=None,
                    updated_at=deleted.updated_at,
                    deleted_at=deleted.deleted_at,
                    last_error_code=None,
                    delete_idempotency_key=idempotency_key,
                )
            )
        except IntegrityError as error:
            self._session.rollback()
            raise MaterialIdempotencyConflict(
                "idempotency key was already used to delete another material"
            ) from error
        # Explicit deletes make the immediate invalidation guarantee clear
        # even on SQLite connections where FK pragma was not enabled.
        self._session.execute(
            delete(ResearchMaterialBlockRow).where(
                ResearchMaterialBlockRow.material_id == str(material_id)
            )
        )
        self._session.execute(
            delete(ResearchMaterialParseVersionRow).where(
                ResearchMaterialParseVersionRow.material_id == str(material_id)
            )
        )
        self._session.execute(
            delete(ResearchMaterialBlobRow).where(
                ResearchMaterialBlobRow.material_id == str(material_id)
            )
        )
        return deleted

    @staticmethod
    def _to_ingestion(
        row: ResearchMaterialIngestionJobRow | None,
    ) -> MaterialIngestionJob | None:
        if row is None:
            return None
        return MaterialIngestionJob(
            job_id=UUID(row.job_id),
            material_id=UUID(row.material_id),
            user_id=UUID(row.user_id),
            task_id=UUID(row.task_id),
            parse_id=UUID(row.parse_id),
            ingestion_status=MaterialIngestionStatus(row.ingestion_status),
            attempt_count=row.attempt_count,
            max_attempts=row.max_attempts,
            available_at=_utc(row.available_at),
            lease_expires_at=_utc(row.lease_expires_at) if row.lease_expires_at else None,
            error_code=row.error_code,
            created_at=_utc(row.created_at),
            updated_at=_utc(row.updated_at),
            completed_at=_utc(row.completed_at) if row.completed_at else None,
        )

    @staticmethod
    def _to_domain(row: ResearchMaterialRow | None) -> ResearchMaterial | None:
        if row is None:
            return None
        return ResearchMaterial(
            material_id=UUID(row.material_id),
            user_id=UUID(row.user_id),
            task_id=UUID(row.task_id),
            idempotency_key=row.idempotency_key,
            original_filename=row.original_filename,
            display_name=row.display_name,
            media_type=row.media_type,
            material_format=MaterialFormat(row.material_format),
            material_kind=MaterialKind(row.material_kind),
            size_bytes=row.size_bytes,
            content_hash=row.content_hash,
            status=MaterialStatus(row.status),
            current_parse_id=UUID(row.current_parse_id) if row.current_parse_id else None,
            current_parse_version=row.current_parse_version,
            processing_policy_version=row.processing_policy_version,
            created_at=_utc(row.created_at),
            updated_at=_utc(row.updated_at),
            deleted_at=_utc(row.deleted_at) if row.deleted_at else None,
            last_error_code=row.last_error_code,
        )

    def _to_parse(self, row: ResearchMaterialParseVersionRow | None) -> MaterialParseVersion | None:
        if row is None:
            return None
        blocks = tuple(
            block
            for block_row in self._session.scalars(
                select(ResearchMaterialBlockRow)
                .where(ResearchMaterialBlockRow.parse_id == row.parse_id)
                .order_by(ResearchMaterialBlockRow.ordinal)
            )
            if (block := self._to_block(block_row)) is not None
        )
        return MaterialParseVersion(
            parse_id=UUID(row.parse_id),
            material_id=UUID(row.material_id),
            version=row.version,
            parser_name=row.parser_name,
            parser_version=row.parser_version,
            schema_version=row.schema_version,
            status=MaterialStatus(row.status),
            full_text=row.full_text,
            structured_document=dict(row.structured_document or {}),
            blocks=blocks,
            content_hash=row.content_hash,
            created_at=_utc(row.created_at),
            completed_at=_utc(row.completed_at) if row.completed_at else None,
            error_code=row.error_code,
        )

    @staticmethod
    def _to_block(row: ResearchMaterialBlockRow | None) -> MaterialBlock | None:
        if row is None:
            return None
        from qunxue_api.modules.research_materials import MaterialLocator

        return MaterialBlock(
            segment_id=row.segment_id,
            parse_id=UUID(row.parse_id),
            material_id=UUID(row.material_id),
            ordinal=row.ordinal,
            kind=row.kind,
            text=row.text,
            content_hash=row.content_hash,
            locator=MaterialLocator.from_dict(row.locator),
        )
