"""Mounted HTTP cut-over: old DTOs, no provider in the request, stop-before-fallback."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event, current_thread
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_transcription_api import _wav_sample
from test_transcription_atomic_admission import _LocalProvider, _prepare
from test_transcription_worker import Provider, _count, db, jobs, migrated

from qunxue_api import bootstrap
from qunxue_api.app_resources import AppResources, build_theory_evidence_source
from qunxue_api.modules.transcription import (
    KnownTaskObservation,
    KnownTaskState,
    TranscriptionUnavailable,
)
from qunxue_api.settings import Settings

__all__ = ["db", "migrated"]


def _app(database, mode, source, timeout=8):
    settings = Settings(
        _env_file=None,
        database_url=str(database.engine.url),
        runtime_mode="mock",
        transcription_execution=mode,
        transcription_timeout_seconds=timeout,
    )
    return bootstrap.create_app(
        settings=settings,
        database=database,
        require_email_verification=False,
        app_resources=AppResources(
            theory_evidence_source_factory=build_theory_evidence_source,
            transcription_job_provider=source,
        ),
    )


def _start(client, route, key="synthetic-job"):
    return client.post(f"{route}/transcription/runs", headers={"Idempotency-Key": key})


def _versions(client, route):
    response = client.get(f"{route}/transcription")
    assert response.status_code == 200
    return response.json()


def test_cutover_real_http_one_submit_replay_pause_and_rollback(db, monkeypatch):
    tape = []
    entered, release = Event(), Event()

    def stage(name):
        assert current_thread().name == "qunxue-transcription"
        tape.append(name)
        if name == "submit":
            entered.set()
            assert release.wait(8)

    provider = Provider(stage)
    monkeypatch.setattr(bootstrap, "_build_transcription_provider", pytest.fail)
    app = _app(db, "worker", provider)
    with TestClient(app) as client:
        _, route, prior = _prepare(client)
        cookies = dict(client.cookies)
        assert _versions(client, route)["automatic_provider"] == provider.identity.provider_name
        assert _start(client, route, "seed-import").status_code == 409
        with ThreadPoolExecutor(max_workers=1) as pool:
            call = pool.submit(_start, client, route)
            try:
                assert entered.wait(8)
                assert _versions(client, route)["status"] == "processing"
                assert _start(client, route).status_code == 409
                assert _start(client, route, "other-client").status_code == 409
                assert _count(db, jobs) == 1
            finally:
                release.set()
            response = call.result(timeout=10)
        assert response.status_code == 201, response.text
        version = response.json()
        assert version["version"] == 2 and version["source"] == "automatic"
        assert version["segments"][0]["text"] == "合成录音。"
        assert _start(client, route).json() == version
        assert tape == ["submit", "read", "download"]
        assert [v["version"] for v in _versions(client, route)["versions"]] == [2, 1]
        assert client.get(route + "/content").content == _wav_sample()
    assert not app.state.transcription_dispatch.available
    with TestClient(_app(db, "paused", provider), cookies=cookies) as client:
        assert _start(client, route, "paused-key").status_code == 503
        assert not _versions(client, route)["automatic_available"]
        assert _versions(client, route)["current_version"] == version
    sync = _LocalProvider()
    monkeypatch.setattr(bootstrap, "_build_transcription_provider", lambda _: sync)
    with TestClient(_app(db, "legacy", provider), cookies=cookies) as client:
        assert _start(client, route).json() == version
        assert sync.calls == 0
        assert _start(client, route, "new-legacy-key").json()["version"] == 3
        assert sync.calls == 1
    with TestClient(_app(db, "worker", provider), cookies=cookies) as client:
        assert _versions(client, route)["versions"][-1]["version_id"] == prior["version_id"]
        assert _start(client, route).json() == dict(version, is_current=False)
        assert _start(client, route, "new-legacy-key").status_code == 409
        assert client.get(route + "/content").content == _wav_sample()
    assert tape == ["submit", "read", "download"] and _count(db, jobs) == 1


def test_pending_after_request_deadline_restarts_from_exact_receipt(db):
    tape = []
    polled = Event()

    class StillProcessing(Provider):
        def read_known_task(self, task_id, *, read_is_current):
            assert read_is_current(task_id)
            self.effect(task_id)
            polled.set()
            return KnownTaskObservation(task_id, KnownTaskState.PENDING)

    with TestClient(_app(db, "worker", StillProcessing(tape.append), timeout=0.2)) as client:
        _, route, _ = _prepare(client)
        cookies = dict(client.cookies)
        response = _start(client, route)
        assert response.status_code == 409 and "刷新" in response.text
        assert polled.wait(8)
    assert tape == ["submit", "fixture-receipt-A"]
    with TestClient(_app(db, "paused", None), cookies=cookies) as client:
        assert _versions(client, route)["status"] == "processing"
        assert _start(client, route).status_code == 503
        assert tape == ["submit", "fixture-receipt-A"]
    with TestClient(_app(db, "worker", Provider(tape.append)), cookies=cookies) as client:
        deadline = monotonic() + 12
        while _versions(client, route)["status"] == "processing":
            assert monotonic() < deadline
            sleep(0.1)
        assert _start(client, route).json()["version"] == 2
        assert tape == ["submit", "fixture-receipt-A", "read", "download"]
        assert _count(db, jobs) == 1


def test_timeout_after_submit_does_not_upload_twice_or_create_false_version(db):
    tape = []

    def timed_out(stage):
        tape.append(stage)
        raise TimeoutError("private provider reply")

    with TestClient(_app(db, "worker", Provider(timed_out))) as client:
        _, route, _ = _prepare(client)
        cookies = dict(client.cookies)
        response = _start(client, route)
        assert response.status_code == 409 and "暂停自动重试" in response.text
        assert "private" not in response.text
    with TestClient(_app(db, "worker", Provider(tape.append)), cookies=cookies) as client:
        assert _start(client, route).status_code == 409
        assert _start(client, route, "new-click").status_code == 409
        assert [v["version"] for v in _versions(client, route)["versions"]] == [1]
        assert client.get(route + "/content").content == _wav_sample()
    assert tape == ["submit"]
    with db.engine.connect() as connection:
        assert connection.execute(select(jobs.c.phase)).scalar_one() == "submission_uncertain"


def test_worker_requires_explicit_provider_and_exact_guard_even_on_startup(db):
    with pytest.raises(ValueError, match="checkpointed provider"):
        _app(db, "worker", None)
    with db.engine.begin() as conn:
        conn.exec_driver_sql("DROP TRIGGER research_material_transcription_slot_invalidate")
    with pytest.raises(TranscriptionUnavailable), TestClient(
        _app(db, "worker", Provider(pytest.fail))
    ):
        pytest.fail("no repair at startup")
    with TestClient(_app(db, "paused", None)) as client:
        assert client.app.state.transcription_dispatch is None
