import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import event
from test_research_analysis_api import _authenticate, _pending_coding_plan

from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.modules.research_analysis import AnalysisCodingPlan, AnalysisWriteRequest

_Decision = tuple[UUID, str, str]


def _request(
    client: TestClient,
    plan: AnalysisCodingPlan,
    key: str,
    decisions: tuple[_Decision, ...],
    *,
    version: int | None = None,
) -> Response:
    return client.post(
        f"/api/research-tasks/{plan.task_id}/analysis/coding-plans/{plan.plan_id}/decision",
        headers={"Idempotency-Key": key},
        json={
            "expected_version": plan.version if version is None else version,
            "decisions": [
                {"item_id": str(item_id), "decision": decision, "reason": reason}
                for item_id, decision, reason in decisions
            ],
        },
    )


def _snapshot(client: TestClient, plan: AnalysisCodingPlan, code_id: UUID, *keys: str):
    owner = {"user_id": plan.user_id, "task_id": plan.task_id}
    with client.app.state.database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        return {
            "plans": repository.list_coding_plans(**owner),
            "code": repository.get_code(code_id, **owner),
            "annotations": repository.list_annotations(**owner),
            "audit": repository.list_audit_events(**owner),
            "receipts": {
                key: repository.get_write(**owner, namespace="api", idempotency_key=key)
                for key in keys
            },
        }


@pytest.mark.parametrize(
    ("first", "second"),
    [("rejected", "confirmed"), ("confirmed", "rejected"), ("confirmed", "confirmed")],
)
def test_coding_plan_rejects_duplicate_item_choices_without_writing(
    client: TestClient, first: str, second: str
) -> None:
    _, code, plan = _pending_coding_plan(client)
    item_id = plan.items[0].item_id
    key = "duplicate-review"
    item_key = f"coding-plan:{plan.plan_id}:item:{item_id}"
    before = _snapshot(client, plan, code.code_id, key, item_key)
    analysis_writes: list[str] = []

    def record(_connection, _cursor, statement, _parameters, _context, _executemany) -> None:
        sql = statement.lower().lstrip()
        if "research_analysis_" in sql and sql.startswith(("insert ", "update ", "delete ")):
            analysis_writes.append(sql)

    engine = client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = _request(
            client,
            plan,
            key,
            (
                (item_id, first, "same stated reason"),
                (item_id, second, "same stated reason"),
            ),
        )
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert response.json()["error"]["message"] == "every coding plan item requires one decision"
    assert _snapshot(client, plan, code.code_id, key, item_key) == before
    assert not analysis_writes

    # An invalid command did not claim this key; the corrected one can still apply.
    accepted = _request(client, plan, key, ((item_id, "confirmed", "reviewed"),))
    assert accepted.status_code == 200, accepted.text


@pytest.mark.parametrize("accepted_choice", ["confirmed", "rejected"])
def test_fresh_terminal_action_loses_but_receipt_and_stale_order_remain(
    client: TestClient, accepted_choice: str
) -> None:
    _, code, plan = _pending_coding_plan(client)
    item_id = plan.items[0].item_id
    choice = ((item_id, accepted_choice, "original review"),)
    original = _request(client, plan, "original-review", choice)
    assert original.status_code == 200, original.text
    next_version = original.json()["version"]
    assert next_version == plan.version + 1
    opposite = "rejected" if accepted_choice == "confirmed" else "confirmed"
    changed = ((item_id, opposite, "changed review"),)
    keys = ("original-review", "fresh-terminal-review", "fresh-stale-review")
    before = _snapshot(client, plan, code.code_id, *keys)
    assert before["receipts"][keys[0]] is not None
    assert before["receipts"][keys[1]] is None

    replay = _request(client, plan, keys[0], choice)
    mismatch = _request(client, plan, keys[0], changed)
    stale = _request(client, plan, keys[2], changed)
    terminal = _request(client, plan, keys[1], changed, version=next_version)
    read_back = client.get(f"/api/research-tasks/{plan.task_id}/analysis")

    assert replay.status_code == 200
    assert replay.content == original.content
    assert mismatch.status_code == 409
    assert mismatch.json()["error"]["code"] == "idempotency_conflict"
    assert stale.status_code == 409
    assert stale.json()["error"]["message"] == "stale coding plan version"
    assert terminal.status_code == 409, terminal.text
    assert terminal.json()["error"]["code"] == "conflict"
    assert terminal.json()["error"]["message"] == "coding plan is already decided"
    assert read_back.json()["coding_plans"] == [original.json()]
    assert _snapshot(client, plan, code.code_id, *keys) == before


def test_valid_unordered_item_set_and_legacy_receipts_still_replay(client: TestClient) -> None:
    owner, code, seed = _pending_coding_plan(client)
    anchor = seed.items[0]
    item = {
        "material_id": anchor.material_id,
        "parse_id": anchor.parse_id,
        "segment_id": anchor.segment_id,
        "quote_start": anchor.quote_start,
        "quote_end": anchor.quote_end,
        "code_id": anchor.code_id,
        "confidence": 0.8,
        "rationale": "Review this synthetic source.",
    }
    with client.app.state.research_analysis_application_scope() as application:
        plan = application.propose_coding_plan_from_agent(
            **owner,
            title="Two proposed items",
            rationale="Allow independent choices for the two items.",
            items=(item, item),
            conversation_id=uuid4(),
            agent_run_id=uuid4(),
            agent_turn_id=uuid4(),
            tool_call_id="multi-item-coding-review",
        )
    first, second = plan.items
    database = client.app.state.database

    choices = (
        (second.item_id, "rejected", "  keep unassigned "),
        (first.item_id, "confirmed", "ok"),
    )
    reviewed = _request(client, plan, "valid-unordered-review", choices)
    assert reviewed.status_code == 200, reviewed.text
    value = reviewed.json()
    assert value["status"] == "partially_applied"
    assert [item["item_id"] for item in value["items"]] == [str(first.item_id), str(second.item_id)]
    assert [item["status"] for item in value["items"]] == ["applied", "rejected"]
    assert value["items"][1]["decision_reason"] == "keep unassigned"
    assert _request(client, plan, "valid-unordered-review", choices).content == reviewed.content

    invalid_historical = {
        "old-double-review": (plan.version, (*choices, choices[-1])),
        "old-terminal-review": (value["version"], ((first.item_id, "rejected", "obsolete"),)),
    }
    with database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        for key, (version, old_choices) in invalid_historical.items():
            # Previously committed receipts use this exact ordered hash. Seed them independently
            # of the current validation so older accepted request bodies are still replayable.
            payload = {
                "plan_id": str(plan.plan_id),
                "expected_version": version,
                "decisions": [
                    (str(item_id), action, reason) for item_id, action, reason in old_choices
                ],
            }
            canonical = json.dumps(
                payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            )
            repository.reserve_write(
                AnalysisWriteRequest.create(
                    **owner,
                    namespace="api",
                    idempotency_key=key,
                    operation="decide_coding_plan",
                    request_hash=hashlib.sha256(canonical.encode()).hexdigest(),
                    result_kind="coding_plan",
                    result_id=plan.plan_id,
                    now=plan.created_at,
                )
            )

    before = _snapshot(client, plan, code.code_id, *invalid_historical)
    for key, (version, old_choices) in invalid_historical.items():
        response = _request(client, plan, key, old_choices, version=version)
        assert response.status_code == 200, response.text
        assert response.content == reviewed.content
    assert _snapshot(client, plan, code.code_id, *invalid_historical) == before


def test_competing_keys_preserve_the_winner_and_non_owner_cannot_replay(client: TestClient) -> None:
    _, code, plan = _pending_coding_plan(client)
    item_id = plan.items[0].item_id
    choice = ((item_id, "confirmed", "reviewed evidence"),)
    keys = ("parallel-review-one", "parallel-review-two")
    with (
        closing(TestClient(client.app, cookies=client.cookies)) as other,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        pending = (
            pool.submit(_request, client, plan, keys[0], choice),
            pool.submit(_request, other, plan, keys[1], choice),
        )
        responses = [future.result(timeout=15) for future in pending]
    assert sorted(response.status_code for response in responses) == [200, 409]
    winner, losing_key = next(
        (key, other_key)
        for key, other_key, response in zip(keys, reversed(keys), responses, strict=True)
        if response.status_code == 200
    )
    state = _snapshot(client, plan, code.code_id, winner, losing_key)
    assert state["receipts"][winner] is not None
    assert state["receipts"][losing_key] is None
    assert len(state["annotations"]) == 2
    assert len(state["code"].annotation_ids) == 2
    assert [event.action for event in state["audit"]] == [
        "coding_plan.proposed",
        "coding_item.applied",
        "coding_plan.decided",
    ]

    with closing(TestClient(client.app)) as stranger:
        _authenticate(stranger)
        response = _request(stranger, plan, winner, choice)
    assert response.status_code == 404
    assert _snapshot(client, plan, code.code_id, winner, losing_key) == state
