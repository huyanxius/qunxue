import json
import logging
from datetime import timedelta
from threading import Event, current_thread
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_research_material_ingestion import (
    _authenticate,
    _read_ingestion,
    _task,
    _upload_queued_material,
    _wait_for_ingestion,
)

import qunxue_api.application.research_materials as materials
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.bootstrap import create_app

_PREFIX = "material_ingestion_attempt "
_LOGGER = f"{materials.__name__}.ingestion"
_SYNTHETIC_PRIVATE_MESSAGE = "test-exception-not-for-worker-diagnostics"


@pytest.fixture(autouse=True)
def enable_ingestion_logger(unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # Alembic's fixture-time fileConfig disables pre-existing loggers. The worker process
    # in normal service starts separately after migrations.
    monkeypatch.setattr(logging.getLogger(_LOGGER), "disabled", False)


def _events(caplog: pytest.LogCaptureFixture, job_id: UUID) -> list[dict]:
    events = [
        json.loads(record.getMessage().removeprefix(_PREFIX))
        for record in caplog.records
        if record.getMessage().startswith(_PREFIX)
    ]
    return [event for event in events if event["job_id"] == str(job_id)]


def _deferred(client: TestClient) -> tuple[str, dict]:
    _authenticate(client)
    task_id = _task(client)
    client.app_state["schedule_research_material_ingestion"] = lambda _job_id: None
    return task_id, _upload_queued_material(client, task_id)


def test_attempt_diagnostics_join_initial_retry_and_ready_without_private_values(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    client = unstarted_client
    task_id, uploaded = _deferred(client)
    job_id = UUID(uploaded["ingestion_job_id"])
    queued = _read_ingestion(client, job_id)
    caplog.set_level(logging.INFO, logger=_LOGGER)
    monkeypatch.setattr(materials, "_HEALTHY_INGESTION_SAMPLE_RATE", 1, raising=False)
    with client.app.state.research_material_application_scope() as app:
        parser = app._parser
        failed_at = queued.created_at + timedelta(seconds=20)
        app._clock = lambda: failed_at
        app._parser = Mock(side_effect=RuntimeError(_SYNTHETIC_PRIVATE_MESSAGE))
        with pytest.raises(RuntimeError, match=_SYNTHETIC_PRIVATE_MESSAGE):
            app.process_ingestion(job_id)
        retry = _read_ingestion(client, job_id)
        assert retry.completed_at is None
        app._clock = lambda: retry.available_at - timedelta(microseconds=1)
        assert app.process_ingestion(job_id) == retry
        assert len(_events(caplog, job_id)) == 2
        app._clock = lambda: retry.available_at + timedelta(seconds=3)
        app._parser = parser
        ready = app.process_ingestion(job_id)
        assert ready is not None and ready.ingestion_status.value == "ready"
    events = _events(caplog, job_id)
    assert events == [
        {
            "job_id": str(job_id), "transition": transition, "claim_kind": claim_kind,
            "attempt": attempt, "enqueue_age_ms": age, "eligibility_lag_ms": lag, **extra,
        }
        for transition, claim_kind, attempt, age, lag, extra in [
            ("claimed", "initial", 1, 20_000, 20_000, {}),
            ("retry_scheduled", "initial", 1, 20_000, 20_000, {"retry_after_ms": 2_000}),
            ("claimed", "deferred_retry", 2, 25_000, 3_000, {}),
            ("ready", "deferred_retry", 2, 25_000, 3_000, {}),
        ]
    ]
    event_records = [r for r in caplog.records if r.getMessage().startswith(_PREFIX)]
    assert [r.levelno for r in event_records] == [logging.INFO] + [logging.WARNING] * 3
    public = client.get(
        f"/api/research-tasks/{task_id}/materials/{uploaded['material_id']}/ingestion"
    )
    assert public.status_code == 200
    assert public.json()["attempt_count"] == 2
    assert all(
        record.exc_info is None and all(value not in record.getMessage() for value in (
            _SYNTHETIC_PRIVATE_MESSAGE, task_id, uploaded["material_id"], str(ready.parse_id),
        ))
        for record in event_records
    )


@pytest.mark.parametrize("failing_commit", [1, 2])
def test_attempt_diagnostics_do_not_claim_an_uncommitted_write(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
    failing_commit: int,
) -> None:
    client = unstarted_client
    _, uploaded = _deferred(client)
    job_id = UUID(uploaded["ingestion_job_id"])
    caplog.set_level(logging.INFO, logger=_LOGGER)
    monkeypatch.setattr(materials, "_HEALTHY_INGESTION_SAMPLE_RATE", 1, raising=False)
    with (
        pytest.raises(RuntimeError, match="commit blocked"),
        client.app.state.research_material_application_scope() as app,
    ):
        commit = app._commit
        calls = 0

        def failing_transaction():
            nonlocal calls
            calls += 1
            if calls == failing_commit:
                raise RuntimeError("commit blocked")
            commit()

        app._commit = failing_transaction
        app.process_ingestion(job_id)
    events = _events(caplog, job_id)
    assert [e["transition"] for e in events] == (["claimed"] if failing_commit == 2 else [])
    assert _read_ingestion(client, job_id).ingestion_status.value == (
        "processing" if failing_commit == 2 else "queued"
    )


def test_expired_last_attempt_reports_terminal_without_parsing(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    client = unstarted_client
    _, uploaded = _deferred(client)
    job_id = UUID(uploaded["ingestion_job_id"])
    enqueued = _read_ingestion(client, job_id).created_at
    clock = Mock(now=Mock(return_value=enqueued + timedelta(seconds=20)))
    monkeypatch.setattr(materials, "datetime", clock)
    parser = Mock(side_effect=AssertionError("exhausted ingestion must not parse"))
    monkeypatch.setattr("qunxue_api.bootstrap.parse_material", parser)
    with client.app.state.research_material_application_scope() as app:
        for attempt in range(3):
            assert app.claim_ingestion(
                job_id, now=enqueued, lease_duration=timedelta(seconds=2 if attempt == 2 else 0),
            ) is not None
    with client:
        finished = _wait_for_ingestion(client, job_id, status="failed", attempts=3)
        assert finished.completed_at is not None
    parser.assert_not_called()
    assert _events(caplog, job_id) == [{
        "job_id": str(job_id), "transition": "expired_final_terminalized",
        "claim_kind": "expired_final", "attempt": 3, "enqueue_age_ms": 20_000,
        "lease_overdue_ms": 18_000,
    }]


def test_synchronous_upload_does_not_add_worker_events(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    client = unstarted_client
    _authenticate(client)
    task_id = _task(client)
    caplog.set_level(logging.INFO, logger=_LOGGER)
    monkeypatch.setattr(materials, "_HEALTHY_INGESTION_SAMPLE_RATE", 1, raising=False)
    response = client.post(
        f"/api/research-tasks/{task_id}/materials",
        headers={"Idempotency-Key": str(uuid4())},
        data={"material_kind": "field_note"},
        files={"file": ("合成同步笔记.txt", b"synthetic synchronous upload", "text/plain")},
    )
    assert response.status_code == 201
    assert response.json()["ingestion_status"] == "ready"
    assert _events(caplog, UUID(response.json()["ingestion_job_id"])) == []


def test_two_worker_lifespans_only_report_the_winning_ready_attempt(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    first = unstarted_client
    task_id, uploaded = _deferred(first)
    job_id, target_id = UUID(uploaded["ingestion_job_id"]), UUID(uploaded["material_id"])
    queued = _read_ingestion(first, job_id)
    clock = Mock(now=Mock(return_value=queued.created_at + timedelta(seconds=2)))
    monkeypatch.setattr(materials, "datetime", clock)
    old_started, release_old = Event(), Event()
    original_get = SqliteResearchMaterialRepository.get

    def hold_after_claim(repository, material_id, **kwargs):
        if (
            material_id == target_id
            and current_thread().name.startswith("qunxue-material-ingestion")
            and not old_started.is_set()
        ):
            old_started.set()
            assert release_old.wait(timeout=10)
        return original_get(repository, material_id, **kwargs)

    monkeypatch.setattr(SqliteResearchMaterialRepository, "get", hold_after_claim)
    path = f"/api/research-tasks/{task_id}/materials/{target_id}/ingestion"
    with first:
        try:
            assert old_started.wait(timeout=5)
            old_claim = _read_ingestion(first, job_id)
            assert old_claim.attempt_count == 1 and old_claim.lease_expires_at is not None
            clock.now.return_value = old_claim.lease_expires_at + timedelta(seconds=2)
            other = create_app(
                settings=first.app.state.settings, database=first.app.state.database,
                require_email_verification=False,
            )
            with TestClient(other) as second:
                winner = _wait_for_ingestion(second, job_id, status="ready", attempts=2)
                before = first.get(path)
                assert before.status_code == 200
        finally:
            release_old.set()
    after = first.get(path)
    assert (after.status_code, after.content) == (before.status_code, before.content)
    assert _read_ingestion(first, job_id).parse_id == winner.parse_id
    events = _events(caplog, job_id)
    assert [(e["attempt"], e["claim_kind"], e["transition"]) for e in events] == [
        (2, "expired_lease", "claimed"),
        (2, "expired_lease", "ready"),
        (1, "initial", "ownership_lost"),
    ]
    assert [e["lease_overdue_ms"] for e in events[:2]] == [2_000, 2_000]
    assert events[-1]["eligibility_lag_ms"] == 2_000
    assert all(record.levelno >= logging.WARNING for record in caplog.records
               if record.getMessage().startswith(_PREFIX))
