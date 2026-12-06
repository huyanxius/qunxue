"""Server-side contract when two authenticated views edit the same revision."""

import json
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event, get_ident
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from qunxue_api.adapters.sqlite.research_document_model import (
    ResearchDocumentMutationRequestRow,
    ResearchDocumentVersionRow,
)
from qunxue_api.adapters.sqlite.research_document_mutation import (
    SqliteResearchDocumentMutationRepository,
)
from qunxue_api.modules.knowledge_catalog import KnowledgeUsePurpose


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _post(client: TestClient, path: str, payload: dict, status: int = 200) -> dict:
    response = client.post(path, json=payload, headers=_key())
    assert response.status_code == status, response.text
    return response.json()


def _draft_document(client: TestClient) -> dict:
    task = _post(client, "/api/research-tasks", {"entry_type": "direct_input"}, 201)
    task_path = f"/api/research-tasks/{task['task_id']}"
    _post(
        client,
        f"{task_path}/inputs/direct",
        {
            "phenomenon": "社区成员流动后如何协调邻里互助？",
            "research_intent": "对照两种解释框架",
            "context": "独立合成课堂",
        },
    )
    extraction = _post(
        client,
        f"{task_path}/phenomenon-candidates",
        {"expected_task_version": task["version"], "requested_count": 1},
    )
    candidate = extraction["candidates"][0]
    phenomenon = _post(
        client,
        f"{task_path}/phenomenon-candidates/{candidate['candidate_id']}/confirm",
        {"expected_version": candidate["version"]},
    )
    navigation = client.get(f"{task_path}/navigation")
    assert navigation.status_code == 200, navigation.text
    release = client.app.state.knowledge_catalog.current_release(purpose=KnowledgeUsePurpose.MATCH)
    run = _post(
        client,
        f"{task_path}/match-runs",
        {
            "expected_task_version": navigation.json()["version"],
            "phenomenon_query_id": phenomenon["phenomenon_query_id"],
            "phenomenon_version": phenomenon["version"],
            "knowledge_release_id": release.knowledge_release_id,
        },
    )
    candidates = run["candidate_page"]["candidates"]
    primary = next(item["candidate_id"] for item in candidates if item["formal_adoption_eligible"])
    decisions = _post(
        client,
        f"/api/match-runs/{run['match_run_id']}/decisions",
        {
            "expected_match_run_version": run["version"],
            "completion_basis": run["completion_basis"],
            "decisions": [
                {
                    "candidate_id": item["candidate_id"],
                    "candidate_version": item["version"],
                    "action": "adopt" if item["candidate_id"] == primary else "exclude",
                    "reason": "独立合成材料的明确选择",
                    "related_source_ids": item["source_ids"],
                    "related_candidate_ids": [],
                }
                for item in candidates
            ],
            "use_assignments": [
                {
                    "candidate_id": primary,
                    "role_code": "primary",
                    "responsibility": "解释合成案例中的关系变化",
                }
            ],
            "relations": [],
        },
    )
    plan = _post(
        client,
        f"/api/decision-sets/{decisions['decision_set_id']}/confirm",
        {"expected_decision_set_version": decisions["version"]},
    )
    return _post(
        client,
        f"{task_path}/research-documents",
        {
            "theory_plan_id": plan["theory_plan_id"],
            "title": "合成双会话文稿",
            "sections": [
                {
                    "section_id": "research_question",
                    "key": "research_question",
                    "title": "研究问题",
                    "content": "初始历史正文：从一次社区互助观察开始。",
                    "status": "draft",
                }
            ],
        },
        201,
    )


def _save_body(base: dict, text: str) -> dict:
    return {
        "expected_version": base["version"],
        "sections": [{**base["sections"][0], "content": text}, *base["sections"][1:]],
        "change_summary": "根据当前看到的版本明确保存。",
        "source": "user_edit",
    }


@pytest.mark.parametrize("first", ["save", "restore"])
def test_same_revision_save_and_restore_have_one_winner(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Callable[[str, object], None],
    first: str,
) -> None:
    credentials = {
        "email": f"revision-race-{uuid4()}@example.test",
        "password": "research-passphrase",
    }
    owner = _post(client, "/api/session/register", credentials, 201)
    other_session = TestClient(client.app)
    other = _post(other_session, "/api/session/login", credentials)
    assert owner["user"]["user_id"] == other["user"]["user_id"]
    assert owner["session_id"] != other["session_id"]
    historic = _draft_document(client)
    document_path = f"/api/research-documents/{historic['document_id']}"
    saved = client.patch(
        document_path, json=_save_body(historic, "两处会话共同打开的新版正文。"), headers=_key()
    )
    assert saved.status_code == 200, saved.text
    base = saved.json()

    def visible(session: TestClient) -> dict:
        response = session.get(document_path)
        assert response.status_code == 200, response.text
        return response.json()

    def history(session: TestClient) -> list[dict]:
        response = session.get(f"{document_path}/versions")
        assert response.status_code == 200, response.text
        return response.json()["items"]

    def persisted_history() -> list[tuple]:
        row_type = ResearchDocumentVersionRow
        with client.app.state.database.session() as session:
            rows = session.scalars(
                select(row_type)
                .where(row_type.document_id == historic["document_id"])
                .order_by(row_type.version.desc())
            ).all()
            return [
                (row.version, row.revision_id, row.restored_from_version, row.status, row.sections)
                for row in rows
            ]

    assert visible(client) == visible(other_session) == base
    original_history = history(client)
    original_rows = persisted_history()
    assert [row[:2] for row in original_rows] == [
        (doc["version"], doc["revision_id"]) for doc in original_history
    ]
    loser = "restore" if first == "save" else "save"
    calls = {
        "save": (
            client,
            "PATCH",
            document_path,
            _save_body(base, "并行保存会话明确提交的合成正文。"),
        ),
        "restore": (
            other_session,
            "POST",
            f"{document_path}/restore",
            {
                "expected_version": base["version"],
                "source_version": historic["version"],
                "reason": "并行恢复会话明确选择的历史版本。",
            },
        ),
    }
    keys = {action: _key() for action in calls}
    operations_by_key = {key["Idempotency-Key"]: action for action, key in keys.items()}
    original_claim = SqliteResearchDocumentMutationRepository.claim
    entered = Barrier(2, timeout=15)
    first_committed = Event()
    workers: dict[str, int] = {}

    def gated_claim(repository, **kwargs):
        action = operations_by_key.get(kwargs["idempotency_key"])
        if action is not None:
            workers[action] = get_ident()
            # Both authenticated server workers have entered the real mutation
            # repository. Only their order before the original SQLite claim is
            # controlled; no transaction, response, or result is mocked.
            entered.wait()
            if action == loser:
                assert first_committed.wait(timeout=15), "first write did not complete"
        return original_claim(repository, **kwargs)

    def send(action: str, *, expected_version: int | None = None):
        session, method, url, payload = calls[action]
        if expected_version is not None:
            payload = {**payload, "expected_version": expected_version}
        return session.request(
            method, url, json=payload, headers=keys[action] if expected_version is None else _key()
        )

    with monkeypatch.context() as gate, ThreadPoolExecutor(max_workers=2) as pool:
        gate.setattr(SqliteResearchDocumentMutationRepository, "claim", gated_claim)
        pending = {action: pool.submit(send, action) for action in calls}
        try:
            winner_response = pending[first].result(timeout=20)
            assert winner_response.status_code == 200, winner_response.text
            winner = winner_response.json()
            # Another HTTP read proves persistence, not just an in-flight value.
            assert visible(TestClient(client.app, cookies=client.cookies)) == winner
            assert len(set(workers.values())) == 2
        finally:
            first_committed.set()
        rejected = pending[loser].result(timeout=20)

    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"]["code"] == "validation_error"
    stale_reason = "stale research document version"
    assert rejected.json()["error"]["message"] == stale_reason
    assert winner["version"] == base["version"] + 1
    assert winner["revision_id"] != base["revision_id"]
    assert winner["sections"] == (
        calls["save"][3]["sections"] if first == "save" else historic["sections"]
    )
    assert winner["restored_from_version"] == (historic["version"] if first == "restore" else None)
    assert history(other_session) == [winner, *original_history]
    winner_rows = persisted_history()
    assert winner_rows[1:] == original_rows
    assert winner_rows[0][:4] == (
        winner["version"],
        winner["revision_id"],
        winner["restored_from_version"],
        winner["status"],
    )

    replay = send(first)
    repeated_conflict = send(loser)
    assert replay.status_code == 200, replay.text
    assert replay.json() == winner
    assert repeated_conflict.status_code == 409, repeated_conflict.text
    assert repeated_conflict.json()["error"]["message"] == stale_reason
    assert history(client) == [winner, *original_history]
    assert persisted_history() == winner_rows
    with client.app.state.database.session() as db:
        rows = db.scalars(
            select(ResearchDocumentMutationRequestRow).where(
                ResearchDocumentMutationRequestRow.idempotency_key.in_(operations_by_key)
            )
        ).all()
        assert [
            (row.result_id, row.result_version) for row in rows if row.status == "completed"
        ] == [(winner["document_id"], winner["version"])]

    assert visible(calls[loser][0]) == winner
    recovered = send(loser, expected_version=winner["version"])
    assert recovered.status_code == 200, recovered.text
    latest = recovered.json()
    assert latest["version"] == winner["version"] + 1
    assert latest["revision_id"] not in {winner["revision_id"], base["revision_id"]}
    assert latest["sections"] == (
        historic["sections"] if loser == "restore" else calls["save"][3]["sections"]
    )
    assert latest["restored_from_version"] == (historic["version"] if loser == "restore" else None)
    assert visible(client) == visible(other_session) == latest
    assert history(client) == [latest, winner, *original_history]
    final_rows = persisted_history()
    assert final_rows[1:] == winner_rows
    assert final_rows[0][:4] == (
        latest["version"],
        latest["revision_id"],
        latest["restored_from_version"],
        latest["status"],
    )
    record_property(
        "revision_race",
        json.dumps(
            {
                "first_write": first,
                "distinct_workers": len(set(workers.values())),
                "base": base["version"],
                "winner_http": winner_response.status_code,
                "loser_http": rejected.status_code,
                "winner": winner["version"],
                "replay_http": replay.status_code,
                "stale_retry_http": repeated_conflict.status_code,
                "recovery_http": recovered.status_code,
                "final": latest["version"],
                "history_rows": [len(original_rows), len(winner_rows), len(final_rows)],
            },
            sort_keys=True,
        ),
    )
