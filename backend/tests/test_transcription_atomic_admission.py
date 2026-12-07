from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import UTC, datetime
from threading import Barrier, Event
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from test_transcription_api import _authenticate, _task, _upload_media, _wav_sample

from qunxue_api import bootstrap
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlockRow,
    ResearchMaterialParseVersionRow,
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.research_material_repository import (
    SqliteResearchMaterialRepository,
)
from qunxue_api.modules.research_materials import MaterialStatus, MaterialVersionConflict
from qunxue_api.modules.transcription import (
    ParsedTranscript,
    ProcessingLocation,
    TranscriptionError,
    TranscriptSegment,
)

_SRT = {"file": ("prior.srt", b"1\n00:00:00,000 --> 00:00:00,080\nA: Source.\n", "text/plain")}


class _LocalProvider:
    name = "synthetic-no-network"
    available = True
    processing_location = ProcessingLocation.LOCAL

    def __init__(self) -> None:
        self.started = Event()
        self.release = Event()
        self.release.set()
        self.calls = 0
        self.fail = False

    def transcribe(self, *, filename: str, media_type: str, content: bytes) -> ParsedTranscript:
        assert media_type == "audio/wav" and content == _wav_sample()
        self.calls += 1
        self.started.set()
        assert self.release.wait(timeout=12), "simulated provider was not released"
        if self.fail:
            raise TranscriptionError("private synthetic provider failure")
        return ParsedTranscript(
            source_format="mock",
            segments=(TranscriptSegment(ordinal=0, text="Synthetic.", start_ms=0, end_ms=80),),
        )


@pytest.fixture
def mounted_transcription(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch):
    provider = _LocalProvider()
    monkeypatch.setattr(bootstrap, "_build_transcription_provider", lambda _: provider)
    return request.getfixturevalue("plain_client"), provider


def _prepare(client: TestClient):
    _authenticate(client)
    task_id = _task(client)
    material_id = _upload_media(client, task_id)["material_id"]
    profile = client.patch(
        f"/api/research-tasks/{task_id}/material-archive/materials/{material_id}",
        headers={"Idempotency-Key": "configure-synthetic-media"},
        json={
            "research_role": "empirical_material", "specific_type": "interview_transcript",
            "stage": "collection", "batch_id": None, "tags": [], "collection_ids": [],
            "sensitivity": "sensitive", "consent_scope": "project_only",
            "deidentification_status": "complete", "model_processing_scope": "local_only",
        },
    )
    assert profile.status_code == 200
    route = f"/api/research-tasks/{task_id}/materials/{material_id}"
    imported = client.post(
        f"{route}/transcription/imports", headers={"Idempotency-Key": "seed-import"}, files=_SRT,
    )
    assert imported.status_code == 201
    return material_id, route, imported.json()


def _snapshot(database: Database, material_id: str):
    # A separate checkout from the pool sees only externally committed state.
    with database.session() as observer:
        material = observer.get(ResearchMaterialRow, material_id)
        assert material is not None
        keys = frozenset(observer.scalars(select(ResearchMaterialReparseRequestRow.idempotency_key)
            .where(ResearchMaterialReparseRequestRow.material_id == material_id)))
        parses = tuple(observer.scalars(select(ResearchMaterialParseVersionRow.version)
            .where(ResearchMaterialParseVersionRow.material_id == material_id)
            .order_by(ResearchMaterialParseVersionRow.version)))
        blocks = tuple(observer.scalars(select(ResearchMaterialBlockRow.text)
            .where(ResearchMaterialBlockRow.material_id == material_id)
            .order_by(ResearchMaterialBlockRow.parse_id, ResearchMaterialBlockRow.ordinal)))
        return material.status, material.current_parse_version, keys, parses, blocks


def test_two_mounted_clients_only_admit_the_winning_transcription(mounted_transcription) -> None:
    first, provider = mounted_transcription
    database = first.app.state.database
    material_id, route, prior = _prepare(first)
    path = f"{route}/transcription"
    peer = TestClient(first.app, cookies=dict(first.cookies))
    provider.release.clear()
    start = Barrier(2, timeout=5)

    def request_run(client, key):
        start.wait()
        return client.post(path + "/runs", headers={"Idempotency-Key": key})

    try:
        with ThreadPoolExecutor(max_workers=2) as workers:
            requests = {
                workers.submit(request_run, first, "first-tab"): ("first-tab", first),
                workers.submit(request_run, peer, "second-tab"): ("second-tab", peer),
            }
            try:
                assert provider.started.wait(timeout=8)
                finished, pending = wait(requests, timeout=8, return_when=FIRST_COMPLETED)
                loser, = finished
                winner, = pending
                key, winning_client = requests[winner]
                _, losing_client = requests[loser]
                assert loser.result().status_code == 409

                duplicate = losing_client.post(path + "/runs", headers={"Idempotency-Key": key})
                assert duplicate.status_code == 409
                assert duplicate.json()["error"]["code"] == "transcript_version_conflict"
                assert duplicate.json()["error"]["message"] == (
                    "transcript request is still being processed"
                )
                imported = losing_client.post(
                    path + "/imports", headers={"Idempotency-Key": "while-pending-import"},
                    files=_SRT,
                )
                assert imported.status_code == 409
                corrected = losing_client.post(
                    path + "/versions", headers={"Idempotency-Key": "while-pending-correction"},
                    json={"base_version_id": prior["version_id"], "segments": prior["segments"]},
                )
                assert corrected.status_code == 409
                assert _snapshot(database, material_id) == (
                    "parsing", 1, {"seed-import", key}, (1,), (prior["segments"][0]["text"],),
                )
                visible = losing_client.get(path).json()
                assert visible["status"] == "processing"
                assert visible["current_version"] == prior
                assert losing_client.get(route + "/content").content == _wav_sample()
                assert provider.calls == 1
            finally:
                provider.release.set()
            resolved = winner.result(timeout=8)
        assert resolved.status_code == 201
        assert resolved.json()["version"] == 2
        replay = winning_client.post(path + "/runs", headers={"Idempotency-Key": key})
        assert (replay.status_code, replay.content, provider.calls) == (201, resolved.content, 1)
        assert _snapshot(database, material_id)[:4] == (
            "ready", 2, {"seed-import", key}, (1, 2),
        )
    finally:
        peer.close()


def test_admission_savepoint_does_not_commit_the_outer_sqlite_transaction(
    mounted_transcription,
) -> None:
    client, _ = mounted_transcription
    database: Database = client.app.state.database
    material_id, _, _ = _prepare(client)
    before = _snapshot(database, material_id)
    with (
        pytest.raises(RuntimeError, match="injected outer commit failure"),
        database.session() as session,
    ):
        row = session.get(ResearchMaterialRow, material_id)
        assert row is not None
        driver = session.connection().connection.driver_connection
        assert not driver.in_transaction  # sqlite3 did not BEGIN on that SELECT.
        key = "rollback-admission"
        request = SqliteResearchMaterialRepository(session).reserve_and_begin_transcription(
            UUID(material_id), user_id=UUID(row.user_id), task_id=UUID(row.task_id),
            idempotency_key=key, parse_id=uuid4(), now=datetime.now(UTC),
            expected_current_version=1,
        )
        assert request.idempotency_key == key and driver.in_transaction
        session.refresh(row)
        assert row.status == MaterialStatus.PARSING.value
        assert _snapshot(database, material_id) == before

        def fail_outer_commit(committing_session):
            assert not committing_session.in_nested_transaction()
            raise RuntimeError("injected outer commit failure")

        event.listen(session, "before_commit", fail_outer_commit, once=True)
    assert _snapshot(database, material_id) == before


def test_mounted_conflict_rolls_back_tentative_reservation_and_state(
    mounted_transcription, monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, provider = mounted_transcription
    database = client.app.state.database
    material_id, route, _ = _prepare(client)
    before = _snapshot(database, material_id)
    begin_reparse = SqliteResearchMaterialRepository.begin_reparse

    def reject_after_update(self, *args, **kwargs):
        value = begin_reparse(self, *args, **kwargs)
        assert value is not None and value.status is MaterialStatus.PARSING
        raise MaterialVersionConflict("synthetic failure after tentative update")

    monkeypatch.setattr(SqliteResearchMaterialRepository, "begin_reparse", reject_after_update)
    response = client.post(
        f"{route}/transcription/runs", headers={"Idempotency-Key": "tentative-both-writes"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "transcript_version_conflict"
    assert provider.calls == 0
    assert _snapshot(database, material_id) == before


def test_actual_provider_failure_and_its_replay_still_return_502(mounted_transcription) -> None:
    client, provider = mounted_transcription
    database = client.app.state.database
    material_id, route, prior = _prepare(client)
    provider.fail = True
    path = f"{route}/transcription"
    requests = [
        client.post(path + "/runs", headers={"Idempotency-Key": "provider-failed"})
        for _ in range(2)
    ]
    for response in requests:
        assert response.status_code == 502
        assert response.json()["error"] == {
            "code": "transcription_provider_failed",
            "message": "自动转写服务失败，原始媒体已保留。",
            "trace_id": response.json()["error"]["trace_id"],
        }
        assert "private synthetic provider failure" not in response.text
    assert provider.calls == 1
    assert _snapshot(database, material_id) == (
        "failed", 1, {"seed-import", "provider-failed"}, (1, 2), (prior["segments"][0]["text"],),
    )
    assert client.get(path).json()["current_version"] == prior
    assert client.get(route + "/content").content == _wav_sample()
