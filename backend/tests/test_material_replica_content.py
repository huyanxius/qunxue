"""Exercise the mounted HTTP application with and without the optional reader."""

from contextlib import contextmanager
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_research_material_api import (
    _audio_fixture,
    _authenticate,
    _range_fixture,
    _task,
    _upload,
)

from qunxue_api.adapters.research_materials import parse_material
from qunxue_api.adapters.research_materials.local_blobs import LocalMaterialBlobStore
from qunxue_api.adapters.sqlite.research_material_repository import (
    SqliteResearchMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_task_repository import SqliteResearchTaskRepository
from qunxue_api.application import ResearchMaterialApplication


class _Reads:
    def __init__(self, directory):
        self.store = LocalMaterialBlobStore(directory)
        self.lookups = []
        self.legacy = []

    def read(self, original, *, bounds, read_legacy, legacy_revision=None):
        self.lookups.append(original.material_id)

        def source(offset, count):
            self.legacy.append((offset, count))
            return read_legacy(offset, count)

        return self.store.read(
            original, bounds=bounds, read_legacy=source, legacy_revision=legacy_revision
        )


def _app(client: TestClient) -> FastAPI:
    app = client.app
    assert isinstance(app, FastAPI)
    return app


def _attach(client, directory, monkeypatch):
    reads = _Reads(directory)

    @contextmanager
    def scope():
        with _app(client).state.database.session() as session:
            yield ResearchMaterialApplication(
                materials=SqliteResearchMaterialRepository(session, media_blobs=reads),
                research_tasks=SqliteResearchTaskRepository(session),
                parser=parse_material,
                commit=session.commit,
                rollback=session.rollback,
            )

    monkeypatch.setattr(_app(client).state, "research_material_application_scope", scope)
    return reads


@pytest.mark.parametrize("media_type", ["audio/wav", "video/mp4", "video/webm"])
def test_dual_read_matches_legacy_bytes_headers_and_errors(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    media_type: str,
):
    if media_type == "audio/wav":
        _, material_id, endpoint, payload = _audio_fixture(client)
    else:
        name = f"range-sample.{media_type.removeprefix('video/')}"
        sample = Path(__file__).parent / "fixtures" / "media" / name
        _, material_id, endpoint, payload = _range_fixture(
            client, name, media_type, sample.read_bytes()
        )

    def contract():
        result = []
        for value in (
            None,
            "bytes=0-15",
            "bytes=251-287",
            "bytes=-103",
            f"bytes={len(payload) - 17}-",
            f"bytes={len(payload)}-",
            "bytes=two-three",
            "bytes=9-1",
        ):
            response = client.get(endpoint, headers={"Range": value} if value else {})
            headers = tuple(
                response.headers.get(h)
                for h in (
                    "accept-ranges",
                    "content-disposition",
                    "content-type",
                    "content-length",
                    "content-range",
                    "cache-control",
                    "etag",
                    "vary",
                )
            )
            result.append((response.status_code, response.content, headers))
        return result

    stock = contract()
    assert [entry[0] for entry in stock] == [200, 206, 206, 206, 206, 416, 416, 416]
    assert stock[0][1] == payload
    directory = tmp_path / "replicas"
    directory.mkdir()
    reads = _attach(client, directory, monkeypatch)
    replica = directory / f"{UUID(material_id).hex}.blob"
    replica.write_bytes(payload)
    assert contract() == stock
    assert reads.lookups == [UUID(material_id)] * 5
    assert not reads.legacy

    for invalid in (payload[:10], payload[:-1] + bytes([payload[-1] ^ 1]), None):
        if invalid is None:
            replica.rename(replica.with_suffix(".part"))
        else:
            replica.write_bytes(invalid)
        reads.legacy.clear()
        assert contract() == stock
        assert reads.legacy[0] == (0, len(payload))
        assert len(reads.legacy) >= 5


@pytest.mark.parametrize("damage", ["missing", "same-size", "truncated", "metadata"])
def test_valid_copy_survives_broken_blob_but_two_bad_sources_never_leak(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    damage: str,
):
    _, material_id, endpoint, payload = _audio_fixture(client)
    reads = _attach(client, tmp_path, monkeypatch)
    replica = tmp_path / f"{UUID(material_id).hex}.blob"
    replica.write_bytes(payload)
    with _app(client).state.database.engine.begin() as db:
        if damage == "missing":
            db.exec_driver_sql(
                "DELETE FROM research_material_blobs WHERE material_id=?", (material_id,)
            )
        elif damage == "metadata":
            db.exec_driver_sql(
                "UPDATE research_material_blobs SET content_hash=? WHERE material_id=?",
                ("0" * 64, material_id),
            )
        else:
            corrupt = payload[:-1] if damage == "truncated" else payload[:-1] + b"!"
            db.exec_driver_sql(
                "UPDATE research_material_blobs SET content=? WHERE material_id=?",
                (corrupt, material_id),
            )
    headers = {"Range": "bytes=0-15"}
    assert client.get(endpoint).content == payload
    assert client.get(endpoint, headers=headers).content == payload[:16]
    assert not reads.legacy

    replica.write_bytes(payload[:-1])
    for request in ({}, headers):
        denied = client.get(endpoint, headers=request)
        assert denied.status_code == 404
        assert "content-range" not in denied.headers
        assert denied.json()["error"]["code"] == "research_material_not_found"
    assert reads.legacy


def test_revocation_wrong_task_other_account_and_documents_do_not_consult_store(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    task_id, material_id, endpoint, payload = _audio_fixture(client)
    reads = _attach(client, tmp_path, monkeypatch)
    replica = tmp_path / f"{UUID(material_id).hex}.blob"
    replica.write_bytes(payload)
    headers = {"Range": "bytes=77-100"}
    assert client.get(endpoint, headers=headers).content == payload[77:101]
    assert not reads.legacy

    unrelated_task = _task(client)
    document = _upload(client, task_id).json()["material_id"]
    assert (
        client.get(
            endpoint.replace(material_id, document), headers={"Range": "bytes=0-3"}
        ).status_code
        == 206
    )

    def denied(url):
        for request in ({}, headers):
            response = client.get(url, headers=request)
            assert response.status_code == 404
            assert "content-range" not in response.headers

    denied(endpoint.replace(task_id, unrelated_task))
    assert (
        client.delete(
            endpoint.removesuffix("/content"),
            headers={"Idempotency-Key": str(uuid4())},
        ).status_code
        == 204
    )
    denied(endpoint)
    assert replica.read_bytes() == payload

    # Keep another live file on disk. Switching accounts must still block it.
    key = {"Idempotency-Key": str(uuid4())}

    def upload():
        return client.post(
            f"/api/research-tasks/{task_id}/materials",
            headers=key,
            files={"file": ("replay.wav", payload, "audio/wav")},
        )

    first, replay = upload(), upload()
    assert first.status_code == replay.status_code == 201
    live_id = first.json()["material_id"]
    assert live_id == replay.json()["material_id"]
    live_replica = tmp_path / f"{UUID(live_id).hex}.blob"
    assert not live_replica.exists()
    live_replica.write_bytes(payload)
    assert (
        client.post("/api/session/logout", headers={"Idempotency-Key": str(uuid4())}).status_code
        == 200
    )
    _authenticate(client)
    foreign_endpoint = endpoint.replace(material_id, live_id)
    denied(foreign_endpoint)
    denied(foreign_endpoint.replace(task_id, _task(client)))
    assert reads.lookups == [UUID(material_id)]


def test_same_size_blob_edit_outside_warm_seek_invalidates_cached_proof(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    _, material_id, endpoint, payload = _audio_fixture(client)
    reads = _attach(client, tmp_path, monkeypatch)
    headers = {"Range": "bytes=77-100"}
    assert client.get(endpoint, headers=headers).content == payload[77:101]
    assert sum(size for _, size in reads.legacy) == len(payload)
    # The request and snapshot leases alternate. The first read on each
    # connection must verify the whole BLOB, subsequent seeks need one block.
    assert client.get(endpoint, headers=headers).content == payload[77:101]
    reads.legacy.clear()
    for _ in range(2):
        assert client.get(endpoint, headers=headers).content == payload[77:101]
    assert reads.legacy == [(0, 65536)] * 2
    with _app(client).state.database.engine.begin() as db:
        db.exec_driver_sql(
            "UPDATE research_material_blobs SET content=? WHERE material_id=?",
            (payload[:-1] + b"!", material_id),
        )
    # Check both a commit on the same connection and a concurrent writer's.
    for _ in range(2):
        assert client.get(endpoint, headers=headers).status_code == 404
