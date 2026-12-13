"""Authorize material reads in SQLite before choosing a media source."""

import sqlite3
from collections.abc import Callable
from contextlib import ExitStack
from uuid import UUID, uuid4

from sqlalchemy import func, literal_column, or_, select
from sqlalchemy.engine import Connection

from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlobRow as Blob,
)
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialRow as Material,
)
from qunxue_api.modules.research_materials import (
    MaterialBlobRef,
    MaterialBlobStore,
    MaterialFormat,
    MaterialMediaRange,
    MaterialNotFound,
    MaterialStatus,
)

type _ResolveRange = Callable[[int], tuple[int, int] | None]
_VIDEO_TYPES = tuple(
    fmt.canonical_media_type
    for fmt in MaterialFormat
    if fmt.is_media and fmt.canonical_media_type.startswith("video/")
)


def _driver(connection: Connection) -> sqlite3.Connection:
    driver = connection.connection.driver_connection
    if driver is None:
        raise RuntimeError("material read needs an active SQLite connection")
    return driver


def read_authorized_media(
    connection: Connection,
    *,
    material_id: UUID,
    user_id: UUID,
    task_id: UUID,
    store: MaterialBlobStore | None,
    resolve_range: _ResolveRange | None,
) -> MaterialMediaRange | None:
    """The default seek path still opens only the requested SQLite window."""
    columns = (literal_column("research_material_blobs.rowid"), Material.media_type)
    link = Material.material_id == Blob.material_id
    if store is None:
        query = select(*columns).select_from(Blob).join(Material, link)
    else:
        # The active material is the authority, not the presence of either copy.
        query = (
            select(
                *columns,
                Material.size_bytes,
                Material.content_hash,
                Blob.size_bytes,
                Blob.content_hash,
            )
            .select_from(Material)
            .outerjoin(Blob, link)
            .where(Material.deleted_at.is_(None))
        )
    row = connection.execute(
        query.join(ResearchTaskRow, ResearchTaskRow.task_id == Material.task_id).where(
            Material.material_id == str(material_id),
            Material.user_id == str(user_id),
            Material.task_id == str(task_id),
            ResearchTaskRow.user_id == str(user_id),
            Material.status != MaterialStatus.DELETED.value,
            or_(
                # Keep seeking available for legacy audio MIME types.
                func.substr(Material.media_type, 1, 6) == "audio/",
                Material.media_type.in_(_VIDEO_TYPES),
            ),
        )
    ).one_or_none()
    if row is None:
        return None
    rowid, media_type = row[:2]
    if store is None:
        assert resolve_range is not None  # Normal full downloads stay in the repository.
        driver = _driver(connection)
        with driver.blobopen(Blob.__tablename__, "content", rowid, readonly=True) as blob:
            size = len(blob)
            bounds = resolve_range(size)
            if bounds is None:
                return MaterialMediaRange(media_type, size, None, b"")
            start, end = bounds
            blob.seek(start)
            return MaterialMediaRange(media_type, size, bounds, blob.read(end - start + 1))

    size, digest, blob_size, blob_digest = row[2:]
    if type(size) is not int or size <= 0:
        return None
    bounds = resolve_range(size) if resolve_range is not None else (0, size - 1)
    if bounds is None:
        return MaterialMediaRange(media_type, size, None, b"")
    original = MaterialBlobRef(material_id, size, digest)
    matching_blob = rowid if (blob_size, blob_digest) == (size, digest) else None
    data = _verified_bytes(
        connection, store, original, matching_blob, bounds, is_seek=resolve_range is not None
    )
    if data is None:
        if resolve_range is None:
            return None
        # Don't fall through to an unchecked generic download after verification fails.
        raise MaterialNotFound(str(material_id))
    return MaterialMediaRange(media_type, size, bounds, data)


def _verified_bytes(
    connection: Connection,
    store: MaterialBlobStore,
    original: MaterialBlobRef,
    rowid: int | None,
    bounds: tuple[int, int],
    *,
    is_seek: bool,
) -> bytes | None:
    """Open the old BLOB lazily; a working file costs no SQLite payload read."""
    with ExitStack() as stack:
        blob = None

        def legacy(offset: int, count: int) -> bytes | None:
            nonlocal blob
            if rowid is None:
                return None
            if not is_seek:
                # Ordinary downloads reuse the request session. Bind by stable ID,
                # not a rowid observed outside the dedicated seek transaction.
                payload = connection.scalar(
                    select(Blob.content).where(
                        Blob.material_id == str(original.material_id),
                        Blob.size_bytes == original.size_bytes,
                        Blob.content_hash == original.content_hash,
                    )
                )
                if payload is None or len(payload) != original.size_bytes:
                    return None
                return payload[offset : offset + count]
            if blob is None:
                driver = _driver(connection)
                blob = stack.enter_context(
                    driver.blobopen(Blob.__tablename__, "content", rowid, readonly=True)
                )
            if len(blob) != original.size_bytes:
                return None
            blob.seek(offset)
            return blob.read(count)

        def revision() -> str:
            # SQLite's data_version is comparable *on one connection* and
            # changes after external commits. Include that connection's own
            # writes too. Unrelated writes conservatively invalidate proofs.
            identity = connection.info.setdefault("material_blob_origin", uuid4().hex)
            external = connection.exec_driver_sql("PRAGMA data_version").scalar_one()
            own = _driver(connection).total_changes
            return f"{identity}:{external}:{own}"

        return store.read(
            original,
            bounds=bounds,
            read_legacy=legacy,
            legacy_revision=revision if is_seek else None,
        )
