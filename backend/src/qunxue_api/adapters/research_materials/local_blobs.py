"""Read sealed local media replicas, keeping SQLite as the compatibility source."""

import os
import re
import stat
from collections import OrderedDict
from collections.abc import Callable
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from threading import Lock
from uuid import UUID

from qunxue_api.modules.research_materials import MaterialBlobRef

_BLOCK = 64 * 1024
# At 100 MiB per upload, 32 proofs occupy 1.6 MiB. Do not cache media bytes.
_MAX_ENTRIES = 32
_MAX_BLOCKS = 2048
_DIGEST = sha256().digest_size
type _ReadAt = Callable[[int, int], bytes | None]
type _Stamp = tuple[int, int, int, int, int]
type _ProofKey = tuple[MaterialBlobRef, _Stamp | str | None]


def _stamp(info: os.stat_result) -> _Stamp:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class LocalMaterialBlobStore:
    """Request-independent verifier; no directory scans, copies or writes.

    A release-owned flat directory contains only final <material UUID hex>.blob
    files. Partial copies never have this name. Publication is outside this reader.
    """

    def __init__(self, directory: Path) -> None:
        if not directory.is_absolute():
            raise ValueError("material replica directory must be absolute")
        self._directory = directory
        self._proofs: OrderedDict[_ProofKey, bytes] = OrderedDict()
        self._lock = Lock()

    def read(
        self,
        original: MaterialBlobRef,
        *,
        bounds: tuple[int, int],
        read_legacy: _ReadAt,
        legacy_revision: Callable[[], str] | None = None,
    ) -> bytes | None:
        start, end = bounds
        if (
            not isinstance(original.material_id, UUID)
            or type(original.size_bytes) is not int
            or not 0 <= start <= end < original.size_bytes
            or not isinstance(original.content_hash, str)
            or not re.fullmatch("[a-f0-9]{64}", original.content_hash)
        ):
            return None
        try:
            result = self._local(original, bounds)
        except (OSError, NotImplementedError):
            result = None
        if result is not None:
            return result
        revision = legacy_revision() if legacy_revision is not None else None
        return self._verified(original, bounds, read_legacy, revision)

    def _local(self, original: MaterialBlobRef, bounds: tuple[int, int]) -> bytes | None:
        if not all(hasattr(os, name) for name in ("O_NOFOLLOW", "O_DIRECTORY", "pread")):
            return None
        # Only UUID-derived names are allowed. O_NONBLOCK lets us reject a FIFO
        # without waiting for a writer. Verify and serve via the same descriptor.
        flags = os.O_RDONLY | os.O_NOFOLLOW
        with ExitStack() as stack:
            parent = os.open(self._directory, flags | os.O_DIRECTORY)
            stack.callback(os.close, parent)
            name = f"{original.material_id.hex}.blob"
            fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=parent)
            stack.callback(os.close, fd)
            info = os.fstat(fd)
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or info.st_size != original.size_bytes
            ):
                return None
            stamp = _stamp(info)
            data = self._verified(
                original, bounds, lambda offset, count: os.pread(fd, count, offset), stamp
            )
            return data if _stamp(os.fstat(fd)) == stamp else None

    def _verified(
        self,
        original: MaterialBlobRef,
        bounds: tuple[int, int],
        read: _ReadAt,
        stamp: _Stamp | str | None,
    ) -> bytes | None:
        size = original.size_bytes
        start, end = bounds
        if start == 0 and end == size - 1:
            data = read(0, size)
            if (
                data is None
                or len(data) != size
                or sha256(data).hexdigest() != original.content_hash
            ):
                return None
            return data

        # The first seek proves the whole source against the authoritative SHA.
        # Later seeks re-hash just the touched blocks, including for the legacy
        # BLOB: a cached identity alone must never authorize changed bytes.
        key = original, stamp
        with self._lock:
            proof = self._proofs.get(key)
            if proof is not None:
                self._proofs.move_to_end(key)
        if proof == b"":
            return None  # A checksum mismatch was proved for this exact source version.
        first, last = (0, size - 1) if proof is None else (start, end)
        digest = sha256()
        blocks = bytearray()
        result = bytearray()
        for i in range(first // _BLOCK, last // _BLOCK + 1):
            offset = i * _BLOCK
            count = min(_BLOCK, size - offset)
            block = read(offset, count)
            if block is None or len(block) != count:
                return None
            if proof is None:
                digest.update(block)
                if i < _MAX_BLOCKS:
                    blocks.extend(sha256(block).digest())
            elif sha256(block).digest() != proof[i * _DIGEST : (i + 1) * _DIGEST]:
                return None
            left, right = max(start, offset), min(end + 1, offset + count)
            if left < right:
                result.extend(block[left - offset : right - offset])
        if proof is None:
            if digest.hexdigest() != original.content_hash:
                if stamp is not None:
                    self._remember(key, b"")
                return None
            if stamp is not None and size <= _MAX_BLOCKS * _BLOCK:
                self._remember(key, bytes(blocks))
        return bytes(result)

    def _remember(self, key: _ProofKey, proof: bytes) -> None:
        with self._lock:
            self._proofs[key] = proof
            if len(self._proofs) > _MAX_ENTRIES:
                self._proofs.popitem(last=False)
