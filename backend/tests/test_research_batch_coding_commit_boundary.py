"""Synchronous batch receipts cannot be sent before their transaction commits."""

import sqlite3
from contextlib import closing
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session
from test_research_analysis_api import _authenticate, _task

from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.modules.research_analysis import BatchCodingStatus

_ROWS = (
    "research_batch_coding_runs",
    "research_analysis_annotations",
    "research_analysis_codes",
    "research_analysis_write_requests",
)


def _headers():
    return {"Idempotency-Key": str(uuid4())}


def _fixture(client):
    _authenticate(client)
    task = _task(client)
    uploads = client.post(
        f"/api/research-tasks/{task}/materials",
        headers=_headers(),
        data={"material_kind": "interview_transcript"},
        files={
            "file": (
                "合成观察.txt",
                "项目成员先在周会上核对日程。\n\n大家另约了一次物料交接。".encode(),
                "text/plain",
            )
        },
    )
    assert uploads.status_code == 201, uploads.text
    material = uploads.json()["material_id"]
    url = f"/api/research-tasks/{task}/batch-coding"
    path = Path(client.app.state.database.engine.url.database)
    return task, material, url, path


def _counts(path, task):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as outside:
        return tuple(
            outside.execute(f"SELECT count(*) FROM {name} WHERE task_id=?", (task,)).fetchone()[0]
            for name in _ROWS
        )


def test_batch_is_committed_at_the_first_success_frame(plain_client):
    active = plain_client
    task, material, url, dbfile = _fixture(active)
    sent = []

    async def capture(app_scope, receive, send):
        async def check(frame):
            if frame["type"] == "http.response.start":
                assert app_scope["path"] == url
                sent.append((frame["status"], _counts(dbfile, task)))
            await send(frame)

        await active.app(app_scope, receive, check)

    key = _headers()
    with TestClient(capture, cookies=dict(active.cookies)) as client:
        sent_body = client.post(url, params={"material_id": material}, headers=key)
    assert sent_body.status_code == 201, sent_body.text
    assert sent == [(201, (1, 2, 2, 4))]
    receipt = sent_body.json()
    assert receipt["status"] == "completed" and receipt["processed_segments"] == 2
    assert active.get(f"{url}/{receipt['run_id']}").json() == receipt

    # Existing terminal and unknown-run routes retain the established contract.
    assert active.post(url, params={"material_id": material}, headers=key).json() == receipt
    assert active.post(f"{url}/{receipt['run_id']}/retry", headers=_headers()).status_code == 422
    assert active.get(f"{url}/{uuid4()}").status_code == 404
    assert active.get(f"{url}/not-a-uuid").status_code == 422
    with TestClient(active.app) as unauthenticated:
        assert unauthenticated.get(f"{url}/{receipt['run_id']}").status_code == 401
    assert _counts(dbfile, task) == (1, 2, 2, 4)


def test_failed_write_transaction_never_returns_batch_success(plain_client, monkeypatch):
    owner = plain_client
    task, material, url, dbfile = _fixture(owner)
    saved = SqliteResearchAnalysisRepository.save
    marker = "synthetic-batch-commit-fixture"
    rejected_run_ids = []

    def remember_completed_run(repo, value):
        result = saved(repo, value)
        if value.status is BatchCodingStatus.COMPLETED and str(value.task_id) == task:
            repo._session.info[marker] = str(value.run_id)
        return result

    def fail_requested_fixture(session):
        run_id = session.info.pop(marker, None)
        if run_id is not None:
            rejected_run_ids.append(run_id)
            raise RuntimeError("synthetic commit interruption marker")

    key = _headers()
    with monkeypatch.context() as local_patch:
        local_patch.setattr(SqliteResearchAnalysisRepository, "save", remember_completed_run)
        event.listen(Session, "before_commit", fail_requested_fixture)
        try:
            with TestClient(
                owner.app,
                cookies=dict(owner.cookies),
                raise_server_exceptions=False,
            ) as network_surface:
                response = network_surface.post(url, params={"material_id": material}, headers=key)
        finally:
            event.remove(Session, "before_commit", fail_requested_fixture)

    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert response.headers.get("x-request-id")
    assert len(rejected_run_ids) == 1
    assert owner.get(f"{url}/{rejected_run_ids[0]}").status_code == 404
    assert _counts(dbfile, task) == (0, 0, 0, 0)

    retry = owner.post(url, params={"material_id": material}, headers=key)
    assert retry.status_code == 201
    assert retry.json()["run_id"] not in rejected_run_ids
    assert _counts(dbfile, task) == (1, 2, 2, 4)
    assert owner.post(url, params={"material_id": material}, headers=key).json() == retry.json()
    assert _counts(dbfile, task) == (1, 2, 2, 4)
