"""Only open canonical current versions when restoring the research workbench."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, insert
from sqlalchemy.orm import Session
from test_research_document_repository import _create_document_table, _document
from test_research_tasks import authenticate

from qunxue_api.adapters.sqlite.research_document import (
    SqliteResearchDocumentRepository,
)
from qunxue_api.adapters.sqlite.research_document_model import (
    ResearchDocumentVersionRow,
)
from qunxue_api.adapters.sqlite.theory_matching_model import (
    ConfirmedTheoryPlanRow,
    MatchRunRow,
    TheoryDecisionSetRow,
)

NOW = datetime(2026, 11, 29, 12, tzinfo=UTC)


def _seed_theory_plan(session: Session, task_id: str) -> UUID:
    """Seed the existing foreign-key prerequisites; no model call is needed."""

    run, decision, plan = (uuid4() for _ in range(3))
    session.execute(
        insert(MatchRunRow).values(
            match_run_id=str(run),
            task_id=task_id,
            version=1,
            status="completed",
            snapshot={},
            created_at=NOW,
        )
    )
    session.execute(
        insert(TheoryDecisionSetRow).values(
            decision_set_id=str(decision),
            match_run_id=str(run),
            version=1,
            snapshot={},
            created_at=NOW,
        )
    )
    session.execute(
        insert(ConfirmedTheoryPlanRow).values(
            theory_plan_id=str(plan),
            task_id=task_id,
            match_run_id=str(run),
            decision_set_id=str(decision),
            version=1,
            adopted_candidate_ids=[],
            confirmed_at=NOW,
        )
    )
    return plan


def test_workbench_restore_does_not_decode_history(plain_client: TestClient) -> None:
    authenticate(plain_client)
    created = plain_client.post(
        "/api/research-tasks",
        headers={"Idempotency-Key": str(uuid4())},
        json={"entry_type": "direct_input"},
    )
    assert created.status_code == 201
    task_id = created.json()["task_id"]
    db = plain_client.app.state.database
    document_id = uuid4()
    with db.session() as session:
        plan = _seed_theory_plan(session, task_id)
        repo = SqliteResearchDocumentRepository(session)
        document = replace(
            _document(), task_id=UUID(task_id), document_id=document_id, theory_plan_id=plan,
        )
        for version in range(1, 101):
            repo.add(
                replace(
                    document,
                    revision_id=uuid4(),
                    version=version,
                    created_at=NOW + timedelta(days=int(version == 99)),
                    sections=(replace(document.sections[0], content=f"第 {version} 版中文正文。"),),
                )
            )

    task_documents = f"/api/research-tasks/{task_id}/research-documents"
    document_url = f"/api/research-documents/{document_id}"
    loaded: list[int] = []

    def on_load(row, _context) -> None:
        loaded.append(row.version)

    def open_workbench():
        loaded.clear()
        event.listen(ResearchDocumentVersionRow, "load", on_load)
        try:
            return plain_client.get(task_documents)
        finally:
            event.remove(ResearchDocumentVersionRow, "load", on_load)

    latest = plain_client.get(document_url)
    assert latest.status_code == 200
    assert latest.json()["version"] == 100
    assert latest.json()["sections"][0]["content"] == "第 100 版中文正文。"

    opened = open_workbench()
    assert opened.status_code == 200
    assert opened.json() == {"task_id": task_id, "items": [latest.json()]}
    assert loaded == [100]

    history = plain_client.get(f"{document_url}/versions")
    assert history.status_code == 200
    versions = history.json()["items"]
    assert [item["version"] for item in versions] == list(range(100, 0, -1))
    pinned = plain_client.get(document_url, params={"version": 1})
    assert pinned.status_code == 200
    assert pinned.json() == versions[-1]
    assert pinned.json()["sections"][0]["content"] == "第 1 版中文正文。"

    archived = plain_client.patch(
        f"/api/research-tasks/{task_id}",
        headers={"Idempotency-Key": str(uuid4())},
        json={"expected_version": created.json()["version"], "lifecycle_status": "archived"},
    )
    assert archived.status_code == 200
    assert archived.json()["lifecycle_status"] == "archived"
    assert open_workbench().content == opened.content
    assert loaded == [100]

    with TestClient(plain_client.app) as other_user:
        authenticate(other_user)
        assert other_user.get(task_documents).status_code == 404


def test_latest_list_keeps_original_timestamp_and_id_tie_break() -> None:
    engine = create_engine("sqlite:///:memory:")
    try:
        _create_document_table(engine)
        base = _document()
        first, second, third = (UUID(int=n) for n in (101, 102, 103))
        with Session(engine) as session:
            repo = SqliteResearchDocumentRepository(session)
            # This repository-level compatibility fixture can represent or
            # preserve multiple identity rows without involving account logic.
            for offset, document_id in enumerate((second, third, first)):
                doc = replace(
                    base,
                    document_id=document_id,
                    theory_plan_id=UUID(int=200 + offset),
                    revision_id=uuid4(),
                    created_at=NOW,
                )
                repo.add(doc)
                repo.add(
                    replace(
                        doc,
                        version=2,
                        revision_id=uuid4(),
                        created_at=NOW + timedelta(days=int(document_id == third)),
                    )
                )
            session.commit()
        with Session(engine) as session:
            docs = SqliteResearchDocumentRepository(session).list_for_task(base.task_id)
            assert [(doc.document_id, doc.version) for doc in docs] == [
                (third, 2),
                (first, 2),
                (second, 2),
            ]
    finally:
        engine.dispose()
