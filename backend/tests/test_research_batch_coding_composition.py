"""Mounted batch routes own one durable write scope, even when wiring fails."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session
from test_research_batch_coding_commit_boundary import _counts, _fixture, _headers

from qunxue_api import bootstrap
from qunxue_api.adapters.sqlite.research_analysis_repository import SqliteResearchAnalysisRepository
from qunxue_api.application.research_analysis import ResearchAnalysisApplication
from qunxue_api.modules.research_analysis import BatchCodingStatus


def test_batch_owns_one_analysis_repository_and_builds_its_writer_only_when_needed(
    plain_client, monkeypatch
):
    owner = plain_client
    task, material, url, dbfile = _fixture(owner)
    repositories, writers, committed = [], [], []
    repository_init = SqliteResearchAnalysisRepository.__init__
    analysis_init = ResearchAnalysisApplication.__init__

    def observe_repository(repository, session):
        repositories.append((repository, session))
        repository_init(repository, session)

    def observe_writer(writer, **kwargs):
        writers.append(writer)
        analysis_init(writer, **kwargs)

    def observe_commit(session):
        if any(session is bound_session for _, bound_session in repositories):
            committed.append(session)

    monkeypatch.setattr(SqliteResearchAnalysisRepository, "__init__", observe_repository)
    monkeypatch.setattr(ResearchAnalysisApplication, "__init__", observe_writer)
    event.listen(Session, "before_commit", observe_commit)
    try:
        key = _headers()
        started = owner.post(url, params={"material_id": material}, headers=key)
        assert started.status_code == 201, started.text
        assert len(repositories) == len(writers) == 1
        assert committed == [repositories[0][1]]
        receipt = started.json()
        assert receipt["status"] == "completed"
        assert len(receipt["low_confidence_segments"]) == 2
        assert _counts(dbfile, task) == (1, 2, 2, 4)

        run = f"{url}/{receipt['run_id']}"
        assert owner.get(run).json() == receipt
        assert owner.post(url, params={"material_id": material}, headers=key).json() == receipt
        assert owner.post(f"{run}/retry", headers=_headers()).status_code == 422
        assert len(repositories) == 4
        assert len({id(session) for _, session in repositories}) == 4
        assert len(writers) == 1
        assert _counts(dbfile, task) == (1, 2, 2, 4)
    finally:
        event.remove(Session, "before_commit", observe_commit)


@pytest.mark.parametrize("omit", [True, False], ids=["omitted", "explicit-none"])
def test_batch_wiring_cannot_succeed_without_a_durable_store(plain_client, monkeypatch, omit):
    owner = plain_client
    task, material, url, dbfile = _fixture(owner)
    constructor = bootstrap.ResearchBatchCodingApplication

    def omit_batch_store(**kwargs):
        if omit:
            kwargs.pop("batches")
        else:
            kwargs["batches"] = None
        return constructor(**kwargs)

    headers = _headers()
    with monkeypatch.context() as injection:
        injection.setattr(bootstrap, "ResearchBatchCodingApplication", omit_batch_store)
        with TestClient(
            owner.app, cookies=dict(owner.cookies), raise_server_exceptions=False
        ) as api:
            response = api.post(url, params={"material_id": material}, headers=headers)

    assert response.status_code == 500
    assert _counts(dbfile, task) == (0, 0, 0, 0)
    retry = owner.post(url, params={"material_id": material}, headers=headers)
    assert retry.status_code == 201, retry.text
    assert _counts(dbfile, task) == (1, 2, 2, 4)


def test_commit_interruption_after_annotation_rolls_back_before_the_candidate_or_mark(
    plain_client, monkeypatch
):
    owner = plain_client
    task, material, url, dbfile = _fixture(owner)
    annotation = ResearchAnalysisApplication.create_annotation
    save = SqliteResearchAnalysisRepository.save
    proposed = []
    created = []
    failed = []
    marker = "synthetic-interruption-before-batch-candidate"

    def interrupt_after_annotation(application, **kwargs):
        value = annotation(application, **kwargs)
        created.append(str(value.annotation_id))
        assert _counts(dbfile, task) == (0, 0, 0, 0)
        raise RuntimeError(marker)

    def record_proposal(*args, **kwargs):
        proposed.append(True)
        raise AssertionError("Interrupted annotation should not reach candidate proposal")

    def remember_failed_checkpoint(repository, run):
        value = save(repository, run)
        if run.status is BatchCodingStatus.FAILED and str(run.task_id) == task:
            repository._session.info[marker] = run.run_id
        return value

    def interrupt_commit(session):
        run = session.info.get(marker)
        if run is not None:
            failed.append(run)
            raise RuntimeError(marker)

    headers = _headers()
    with monkeypatch.context() as injection:
        injection.setattr(
            ResearchAnalysisApplication, "create_annotation", interrupt_after_annotation
        )
        injection.setattr(ResearchAnalysisApplication, "propose_code_from_agent", record_proposal)
        injection.setattr(SqliteResearchAnalysisRepository, "save", remember_failed_checkpoint)
        event.listen(Session, "before_commit", interrupt_commit)
        try:
            with TestClient(
                owner.app, cookies=dict(owner.cookies), raise_server_exceptions=False
            ) as api:
                response = api.post(url, params={"material_id": material}, headers=headers)
        finally:
            event.remove(Session, "before_commit", interrupt_commit)

    assert response.status_code == 500
    assert len(created) == len(failed) == 1
    assert proposed == []
    assert _counts(dbfile, task) == (0, 0, 0, 0)
    assert owner.get(f"{url}/{failed[0]}").status_code == 404
    retry = owner.post(url, params={"material_id": material}, headers=headers)
    assert retry.status_code == 201
    assert created[0] not in retry.json()["annotation_ids"]
    assert _counts(dbfile, task) == (1, 2, 2, 4)
