"""Plan decisions and revocations have one domain owner and one write transaction."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from itertools import permutations, product
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import event
from test_research_analysis_api import _pending_coding_plan
from test_research_coding_plan_review import _request, _snapshot

from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.modules.research_analysis import AnalysisCodingPlan, AnalysisCodingPlanStatus


def _revoke(
    client: TestClient, plan: AnalysisCodingPlan, key: str, version: int, reason: str
) -> Response:
    return client.post(
        f"/api/research-tasks/{plan.task_id}/analysis/coding-plans/{plan.plan_id}/revoke",
        headers={"Idempotency-Key": key},
        json={"expected_version": version, "reason": reason},
    )


@pytest.mark.parametrize(
    "version,reason,status,message",
    [
        (1, "outdated", 409, "stale coding plan version"),
        (2, "  ", 422, "coding plan revocation reason is required"),
    ],
)
def test_failed_revoke_neither_reserves_the_retry_key_nor_detaches_an_anchor(
    client: TestClient, version: int, reason: str, status: int, message: str
) -> None:
    _, code, plan = _pending_coding_plan(client)
    decision = ((plan.items[0].item_id, "confirmed", "verified"),)
    assert _request(client, plan, "original-review", decision).status_code == 200
    key = "correctable-revoke"
    before = _snapshot(client, plan, code.code_id, key)
    statements: list[str] = []

    def record(_connection, _cursor, sql, _args, _context, _many):
        sql = sql.lower().lstrip()
        if "research_analysis_" in sql and sql.startswith(("insert ", "update ", "delete ")):
            statements.append(sql)

    app = client.app
    assert isinstance(app, FastAPI)
    engine = app.state.database.engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = _revoke(client, plan, key, version, reason)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert statements == []
    assert response.status_code == status, response.text
    assert response.json()["error"]["message"] == message
    after = _snapshot(client, plan, code.code_id, key)
    assert after["receipts"][key] is None
    assert after == before
    retry = _revoke(client, plan, key, 2, "corrected")
    assert retry.status_code == 200 and retry.json()["status"] == "revoked"


@pytest.mark.parametrize("failure,status", [(ValueError, 422), (LookupError, 404)])
def test_late_revoke_failure_rolls_back_plan_code_audit_and_receipt(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, failure: type[Exception], status: int
) -> None:
    _, code, plan = _pending_coding_plan(client)
    choice = ((plan.items[0].item_id, "confirmed", "verified"),)
    assert _request(client, plan, "original-review", choice).status_code == 200
    key = "late-failure-revoke"
    before = _snapshot(client, plan, code.code_id, key)
    save = SqliteResearchAnalysisRepository.add_coding_plan

    def fail_after_update(repository, value):
        saved = save(repository, value)
        assert saved.status is AnalysisCodingPlanStatus.REVOKED
        raise failure("synthetic late refusal")

    with monkeypatch.context() as patch:
        patch.setattr(SqliteResearchAnalysisRepository, "add_coding_plan", fail_after_update)
        response = _revoke(client, plan, key, 2, "correction")
    assert response.status_code == status
    after = _snapshot(client, plan, code.code_id, key)
    assert [k for k in after if after[k] != before[k]] == []
    assert _revoke(client, plan, key, 2, "correction").status_code == 200


def test_domain_review_is_order_independent_and_revocation_releases_only_its_links(
    client: TestClient,
) -> None:
    _, _, seed = _pending_coding_plan(client)
    plan = replace(seed, items=tuple(replace(seed.items[0], item_id=uuid4()) for _ in range(3)))
    item_ids = tuple(item.item_id for item in plan.items)
    now = plan.created_at
    # All eight approval patterns in all six request orders. The decisions
    # follow original plan order; the idempotency hash still follows wire order.
    for choices in product(("confirmed", "rejected"), repeat=3):
        decisions = tuple(
            (item_id, choice, f" reason {index} ")
            for index, (item_id, choice) in enumerate(zip(item_ids, choices, strict=True))
        )
        accepted = tuple(key for key, action, _ in decisions if action == "confirmed")
        links = {key: uuid4() for key in accepted}
        for order in permutations(decisions):
            review = plan.prepare_review(expected_version=1, decisions=order)
            assert tuple(item.item_id for item in review.confirmed_items) == accepted
            supplied = links.copy()
            updated = review.complete(annotation_ids=supplied, now=now)
            supplied.clear()
            assert updated.version == 2 and plan.version == 1
            assert tuple(item.item_id for item in updated.items) == item_ids
            assert [item.annotation_id for item in updated.items] == [
                links.get(k) for k in item_ids
            ]
            assert [item.decision_reason for item in updated.items] == [
                "reason 0",
                "reason 1",
                "reason 2",
            ]
            assert (
                updated.status.value
                == ("rejected", "partially_applied", "partially_applied", "applied")[len(links)]
            )
            if not links:
                with pytest.raises(ValueError, match="only an applied"):
                    updated.revoke(expected_version=2, reason="release", now=now)
                continue
            revoked, released = updated.revoke(expected_version=2, reason=" release ", now=now)
            assert revoked.version == 3 and updated.version == 2
            assert [(r.item_id, r.annotation_id) for r in released] == list(links.items())
            for original, current in zip(updated.items, revoked.items, strict=True):
                if original.item_id in links:
                    assert current.status.value == "revoked"
                    assert current.annotation_id == links[original.item_id]
                    assert current.decision_reason == "release"
                else:
                    assert current == original
    review = plan.prepare_review(
        expected_version=1,
        decisions=tuple((key, "confirmed", "verified") for key in item_ids),
    )
    links = {key: uuid4() for key in item_ids}
    for wrong in ({}, {**links, uuid4(): uuid4()}, dict.fromkeys(item_ids, uuid4())):
        with pytest.raises(ValueError, match="must match confirmed items"):
            review.complete(annotation_ids=wrong, now=now)


def test_mixed_review_revoke_and_replay_keep_preexisting_and_other_plan_assignments(
    client: TestClient,
) -> None:
    owner, code, seed = _pending_coding_plan(client)
    first = seed.items[0]
    approved = _request(client, seed, "earlier-review", ((first.item_id, "confirmed", "first"),))
    assert approved.status_code == 200
    app = client.app
    assert isinstance(app, FastAPI)
    item = {
        "material_id": first.material_id,
        "parse_id": first.parse_id,
        "segment_id": first.segment_id,
        "quote_start": first.quote_start,
        "quote_end": first.quote_end,
        "code_id": first.code_id,
        "confidence": 0.8,
        "rationale": "synthetic evidence",
    }
    with app.state.research_analysis_application_scope() as application:
        plan = application.propose_coding_plan_from_agent(
            **owner,
            title="review",
            rationale="mixed review",
            items=(item, item, item),
            conversation_id=uuid4(),
            agent_run_id=uuid4(),
            agent_turn_id=uuid4(),
            tool_call_id="second-plan",
        )
    key = "release-second-plan"
    preexisting = _snapshot(client, plan, code.code_id, key)["code"].annotation_ids
    assert len(preexisting) == 2
    one, two, three = plan.items
    choices = (
        (three.item_id, "confirmed", "third"),
        (one.item_id, "confirmed", "first"),
        (two.item_id, "rejected", "second"),
    )
    approved = _request(client, plan, "mixed-review", choices)
    assert approved.status_code == 200
    assert approved.json()["status"] == "partially_applied"
    applied = _snapshot(client, plan, code.code_id, key)
    assert len(applied["code"].annotation_ids) == 4
    assert _request(client, plan, "mixed-review", choices).content == approved.content
    assert _snapshot(client, plan, code.code_id, key) == applied
    revoked = _revoke(client, plan, key, 2, "  rescinded  ")
    assert revoked.status_code == 200
    data = revoked.json()
    assert data["status"] == "revoked" and data["version"] == 3
    assert [item["status"] for item in data["items"]] == ["revoked", "rejected", "revoked"]
    assert [item["decision_reason"] for item in data["items"]] == [
        "rescinded",
        "second",
        "rescinded",
    ]
    after = _snapshot(client, plan, code.code_id, key)
    assert after["code"].annotation_ids == preexisting
    assert after["annotations"] == applied["annotations"]
    assert [e.action for e in after["audit"] if e.plan_id == plan.plan_id] == [
        "coding_plan.proposed",
        "coding_item.applied",
        "coding_item.rejected",
        "coding_item.applied",
        "coding_plan.decided",
        "coding_item.revoked",
        "coding_item.revoked",
        "coding_plan.revoked",
    ]
    assert _revoke(client, plan, key, 2, "  rescinded  ").content == revoked.content
    mismatch = _revoke(client, plan, key, 2, "rescinded")
    assert (
        mismatch.status_code == 409 and mismatch.json()["error"]["code"] == "idempotency_conflict"
    )
    assert _snapshot(client, plan, code.code_id, key) == after


@pytest.mark.parametrize("same_key", [False, True])
def test_concurrent_revoke_serializes_read_claim_and_detach(
    client: TestClient, same_key: bool
) -> None:
    _, code, plan = _pending_coding_plan(client)
    choice = ((plan.items[0].item_id, "confirmed", "verified"),)
    assert _request(client, plan, "original-review", choice).status_code == 200
    keys = ("parallel-revoke-1", "parallel-revoke-1" if same_key else "parallel-revoke-2")
    with (
        closing(TestClient(client.app, cookies=client.cookies)) as peer,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        requests = [
            pool.submit(_revoke, c, plan, k, 2, "correction")
            for c, k in zip((client, peer), keys, strict=True)
        ]
        responses = [request.result(timeout=15) for request in requests]
    assert sorted(response.status_code for response in responses) == (
        [200, 200] if same_key else [200, 409]
    )
    if same_key:
        assert responses[0].content == responses[1].content
    state = _snapshot(client, plan, code.code_id, *keys)
    assert sum(r is not None for r in state["receipts"].values()) == 1
    assert state["code"].annotation_ids == code.annotation_ids
    assert [e.action for e in state["audit"]].count("coding_item.revoked") == 1
    assert [e.action for e in state["audit"]].count("coding_plan.revoked") == 1
