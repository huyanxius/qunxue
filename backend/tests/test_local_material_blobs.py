"""No fixture here needs a database, an HTTP service or user files."""

import os
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest

from qunxue_api.adapters.research_materials.local_blobs import LocalMaterialBlobStore
from qunxue_api.modules.research_materials import MaterialBlobRef

_DATA = bytes(range(251)) * 850
_REF = MaterialBlobRef(uuid4(), len(_DATA), sha256(_DATA).hexdigest())
_NAME = f"{_REF.material_id.hex}.blob"
_SEEK = (70023, 70114)
_FULL = (0, len(_DATA) - 1)


def _no_blob(*_args):
    pytest.fail("unexpected SQLite read")


def test_sealed_file_checks_every_byte_once_then_only_requested_blocks(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    store = LocalMaterialBlobStore(tmp_path)
    replica = tmp_path / _NAME
    replica.write_bytes(_DATA)
    pread = os.pread
    reads = []

    def spy(fd, count, offset):
        reads.append((offset, count))
        return pread(fd, count, offset)

    monkeypatch.setattr(os, "pread", spy)
    assert store.read(_REF, bounds=_SEEK, read_legacy=_no_blob) == _DATA[70023:70115]
    assert sum(size for _, size in reads) == len(_DATA)
    reads.clear()
    assert store.read(_REF, bounds=_SEEK, read_legacy=_no_blob) == _DATA[70023:70115]
    assert reads == [(65536, 65536)]
    assert store.read(_REF, bounds=(65535, 65536), read_legacy=_no_blob) == _DATA[65535:65537]
    assert store.read(_REF, bounds=_FULL, read_legacy=_no_blob) == _DATA
    # The last block changed, not the block requested; even a restored mtime may not
    # keep a newly published, unverified file eligible.
    stamp = replica.stat()
    new = tmp_path / "replacement"
    new.write_bytes(_DATA[:-1] + b"!")
    new.replace(replica)
    os.utime(replica, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    assert store.read(_REF, bounds=_SEEK, read_legacy=lambda *_: None) is None


@pytest.mark.parametrize(
    "fault",
    [
        "absent",
        "partial",
        "short",
        "wrong",
        "link",
        "hardlink",
        "fifo",
        "directory",
        "root-link",
    ],
)
def test_unsealed_or_irregular_file_uses_only_verified_fallback(tmp_path: Path, fault: str):
    directory = tmp_path / "副本"
    replica = directory / _NAME
    if fault != "absent":
        directory.mkdir()
    if fault == "partial":
        replica.with_suffix(".part").write_bytes(_DATA)
    elif fault == "short":
        replica.write_bytes(_DATA[:-1])
    elif fault == "wrong":
        replica.write_bytes(_DATA[:-1] + b"!")
    elif fault in {"link", "hardlink"}:
        outside = tmp_path / "outside"
        outside.write_bytes(_DATA)
        if fault == "link":
            replica.symlink_to(outside)
        else:
            replica.hardlink_to(outside)
    elif fault == "fifo":
        os.mkfifo(replica)
    elif fault == "directory":
        replica.mkdir()
    elif fault == "root-link":
        replica.write_bytes(_DATA)
        directory = tmp_path / "alias"
        directory.symlink_to(replica.parent, target_is_directory=True)

    store = LocalMaterialBlobStore(directory)
    reads = []

    def legacy(offset, count):
        reads.append((offset, count))
        return _DATA[offset : offset + count]

    assert (
        store.read(_REF, bounds=_SEEK, read_legacy=legacy, legacy_revision=lambda: "stable")
        == _DATA[70023:70115]
    )
    assert sum(size for _, size in reads) == len(_DATA)
    reads.clear()
    assert (
        store.read(_REF, bounds=_SEEK, read_legacy=legacy, legacy_revision=lambda: "stable")
        == _DATA[70023:70115]
    )
    assert reads == [(65536, 65536)]
    assert store.read(_REF, bounds=_FULL, read_legacy=legacy) == _DATA
    assert store.read(_REF, bounds=_SEEK, read_legacy=lambda _, n: bytes(n)) is None
    assert store.read(_REF, bounds=_FULL, read_legacy=lambda _, n: bytes(n)) is None
    assert store.read(_REF, bounds=_SEEK, read_legacy=lambda *_: None) is None
    if fault == "absent":
        assert not directory.exists()


def test_stale_or_short_reads_do_not_publish_open_descriptor_bytes(tmp_path, monkeypatch):
    store = LocalMaterialBlobStore(tmp_path)
    replica = tmp_path / _NAME
    replica.write_bytes(_DATA)
    pread = os.pread

    def changing(fd, count, offset):
        data = pread(fd, count, offset)
        if not offset:
            # Last fstat must notice a mutation even if the returned bytes match.
            with replica.open("ab") as file:
                file.write(b"!")
        return data

    monkeypatch.setattr(os, "pread", changing)
    assert store.read(_REF, bounds=_SEEK, read_legacy=lambda *_: None) is None
    replica.write_bytes(_DATA)
    monkeypatch.setattr(os, "pread", lambda *_: b"")
    assert store.read(_REF, bounds=_SEEK, read_legacy=lambda *_: None) is None


def test_malformed_identity_or_out_of_bounds_never_opens_either_source(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="absolute"):
        LocalMaterialBlobStore(Path("relative"))
    store = LocalMaterialBlobStore(tmp_path)
    monkeypatch.setattr(store, "_local", lambda *_: pytest.fail("unexpected file read"))
    for ref, bounds in [
        (replace(_REF, content_hash="bad"), _SEEK),
        (replace(_REF, size_bytes=0), _SEEK),
        (replace(_REF, material_id="../invalid"), _SEEK),
        (_REF, (-1, 100)),
        (_REF, (100, 99)),
        (_REF, (100, len(_DATA))),
    ]:
        assert store.read(ref, bounds=bounds, read_legacy=_no_blob) is None


def test_same_damaged_file_is_not_fully_rehashed_for_every_seek(tmp_path, monkeypatch):
    store = LocalMaterialBlobStore(tmp_path)
    replica = tmp_path / _NAME
    replica.write_bytes(_DATA[:-1] + b"!")
    pread = os.pread
    reads = []

    def spy(fd, count, offset):
        reads.append(count)
        return pread(fd, count, offset)

    monkeypatch.setattr(os, "pread", spy)
    for _ in range(3):
        data = store.read(_REF, bounds=_SEEK, read_legacy=lambda o, n: _DATA[o : o + n])
        assert data == _DATA[70023:70115]
    assert sum(reads) == len(_DATA)
    new = tmp_path / "replacement"
    new.write_bytes(_DATA)
    new.replace(replica)
    assert store.read(_REF, bounds=_SEEK, read_legacy=_no_blob) == _DATA[70023:70115]
