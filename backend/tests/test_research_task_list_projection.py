"""Real HTTP and migrated SQLite checks for bounded project-list navigation."""

from contextlib import closing
from contextvars import ContextVar
from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event
from test_theory_matching_repository import _persistable_run

from qunxue_api.adapters.sqlite import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_intake_model import PhenomenonStateRow
from qunxue_api.adapters.sqlite.theory_matching import SqliteMatchRunRepository
from qunxue_api.modules.theory_matching import MatchRunStatus

_STAMP = datetime(2026, 1, 1, tzinfo=UTC)


def _register(client, label):
    response = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": str(uuid4())},
        json={"email": f"{label}@example.test", "password": "local-test-passphrase"},
    )
    assert response.status_code == 201
    return response.json()["user"]["user_id"]


def _uuid(index, offset):
    return str(UUID(int=index + offset))


def _seed(client, owner, count):
    with client.app.state.database.session() as session:
        for index in range(1, count + 1):
            session.add(
                ResearchTaskRow(
                    task_id=_uuid(index, 10000),
                    user_id=owner,
                    entry_type="direct_input",
                    status="match_generating",
                    version=3,
                    idempotency_key=f"project-fixture-{index}",
                    entry_mode="from_scratch",
                    lifecycle_status="in_progress",
                    project_title=f"Project {index}",
                    current_match_run_id=_uuid(index, 30000),
                    created_at=_STAMP,
                    updated_at=_STAMP,
                )
            )
        session.flush()
        for index in range(1, count + 1):
            task_id = _uuid(index, 10000)
            text = "This fixture's saved body is not list data. " * 50
            session.add(
                PhenomenonStateRow(
                    task_id=task_id,
                    input_id=_uuid(index, 40000),
                    input_version=1,
                    candidate_id=_uuid(index, 20000),
                    candidate_version=1,
                    candidate_status="proposed",
                    phenomenon=text,
                    source_ref_ids=[],
                    evidence_refs=[],
                    missing_information=[],
                    source_traceability="user_input",
                    content_origin="direct_input",
                    model_provider="mock",
                    model_version="fixture",
                    model_capability="mock",
                    model_degraded=False,
                    trace_id=_uuid(index, 50000),
                    request_id=_uuid(index, 60000),
                    contract_version="test.v1",
                    accepted_at=_STAMP,
                )
            )
            snapshot = _persistable_run(UUID(task_id))
            if index % 2 == 0:
                snapshot = replace(
                    snapshot,
                    status=MatchRunStatus.NO_RELIABLE_CANDIDATE,
                    candidates=(),
                    stable_candidate_order=(),
                )
            SqliteMatchRunRepository(session).add(
                replace(
                    snapshot,
                    match_run_id=UUID(_uuid(index, 30000)),
                    phenomenon=replace(snapshot.phenomenon, phenomenon=text),
                )
            )


def _get_with_sql(client, **params):
    reads = []
    engine = client.app.state.database.engine
    # TestClient propagates this context to the HTTP request and its sync
    # dependencies, but not to maintenance tasks started by the lifespan.
    in_request = ContextVar("project_list_budget_request", default=False)

    def trace(_conn, _cursor, sql, *_args):
        if in_request.get():
            reads.append(" ".join(sql.split()))

    event.listen(engine, "before_cursor_execute", trace)
    token = in_request.set(True)
    try:
        result = client.get("/api/research-tasks", params=params)
    finally:
        in_request.reset(token)
        event.remove(engine, "before_cursor_execute", trace)
    return result, reads


def test_project_list_limits_queries_and_selects_only_navigation_fields(plain_client):
    _seed(plain_client, _register(plain_client, "list-budget-owner"), 100)
    reads_by_limit = {}
    for limit in (1, 100):
        result, reads = _get_with_sql(plain_client, limit=limit)
        assert result.status_code == 200
        body = result.json()
        assert body["next_cursor"] is None
        assert [item["task_id"] for item in body["items"]] == [
            _uuid(index, 10000) for index in range(100, 100 - limit, -1)
        ]
        assert body["items"][0]["blocker"]["code"] == "no_reliable_candidate"
        assert body["items"][0]["retry"]["method"] == "POST"
        assert body["items"][0]["current_phenomenon_candidate_id"] == _uuid(100, 20000)
        reads_by_limit[limit] = reads

    # Check after confirming payloads so the old implementation demonstrates
    # this request is functionally valid before failing the performance gate.
    assert {limit: len(reads) for limit, reads in reads_by_limit.items()} == {1: 5, 100: 5}
    for reads in reads_by_limit.values():
        assert all(sql.startswith("SELECT ") for sql in reads)
        for table, columns in (
            ("phenomenon_states", {"task_id", "candidate_id"}),
            ("match_runs", {"match_run_id", "status"}),
        ):
            (sql,) = [sql for sql in reads if f"FROM {table} " in sql]
            selected = sql.split("FROM", 1)[0].removeprefix("SELECT ").strip()
            assert {
                column.strip().removeprefix(table + ".") for column in selected.split(",")
            } == columns


def test_project_list_matches_legacy_navigation_for_mixed_and_missing_states(plain_client):
    _seed(plain_client, _register(plain_client, "list-mixed-owner"), 4)
    with plain_client.app.state.database.session() as session:
        missing = session.get(ResearchTaskRow, _uuid(1, 10000))
        missing.current_match_run_id = str(UUID(int=99999))
        draft = session.get(ResearchTaskRow, _uuid(2, 10000))
        draft.status = "draft"
        draft.current_match_run_id = None
        no_candidate = session.get(PhenomenonStateRow, draft.task_id)
        no_candidate.candidate_id = None
        candidate = session.get(ResearchTaskRow, _uuid(3, 10000))
        candidate.status = "draft"
        candidate.current_match_run_id = None
        candidate.current_phenomenon_candidate_id = _uuid(3, 25000)

    result, _ = _get_with_sql(plain_client, limit=10)
    assert result.status_code == 200
    items = result.json()["items"]
    for item in items:
        detail = plain_client.get(f"/api/research-tasks/{item['task_id']}/navigation")
        assert detail.status_code == 200 and detail.json() == item
    assert items[0]["blocker"]["code"] == "no_reliable_candidate"
    assert items[1]["allowed_actions"] == ["confirm_phenomenon"]
    assert items[1]["current_phenomenon_candidate_id"] == _uuid(3, 25000)
    assert items[2]["allowed_actions"] == ["submit_phenomenon"]
    assert items[2]["current_phenomenon_candidate_id"] is None
    assert items[3]["blocker"] is None

    with closing(TestClient(plain_client.app)) as other:
        no_session, reads = _get_with_sql(other, limit=100)
        assert no_session.status_code == 401
        assert all("FROM research_tasks" not in sql for sql in reads)
        _register(other, "list-different-owner")
        empty, reads = _get_with_sql(other, limit=100)
        assert empty.status_code == 200 and empty.json() == {"items": [], "next_cursor": None}
        assert not any("FROM phenomenon_states" in sql or "FROM match_runs" in sql for sql in reads)
