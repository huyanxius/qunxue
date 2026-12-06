"""Exercise the real receipt, matching writer and legacy SSE at the mounted boundary."""

import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
from threading import Barrier, Event
from uuid import UUID, uuid4

import pytest
import test_agent_theory_plan_confirmation_receipts as receipts
import test_agent_theory_plan_presentation as projection
from fastapi.testclient import TestClient
from pydantic import SecretStr
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from sqlalchemy import event, select, text, update

from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentRunRow
from qunxue_api.adapters.sqlite.agent_theory_plan_receipt_application import (
    _JOURNAL,
    SqliteTheoryPlanReceiptApplicationStore,
)
from qunxue_api.adapters.sqlite.identity_model import UserSessionRow
from qunxue_api.adapters.sqlite.knowledge_catalog_model import KnowledgeReleaseRow
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.theory_matching_model import MatchRunRow

_KEY = "receipt-same-human-action"
_ORIGIN = "http://127.0.0.1"
_B_ENABLED = "agent_theory_plan_confirmation_receipts_enabled"
_C_ENABLED = "agent_theory_plan_receipt_application_enabled"


@pytest.fixture
def chat(client, monkeypatch):
    with receipts.local_client(client.app) as local:
        yield projection.chat.__wrapped__(local, monkeypatch)


def apply(client, base, task, receipt, key=_KEY, *, origin=_ORIGIN, contents=None):
    headers = {"Idempotency-Key": key}
    if origin is not None:
        headers["Origin"] = origin
    return client.post(
        f"{base}/{receipt}/apply",
        json={"task_id": task} if contents is None else contents,
        headers=headers,
    )


def withdraw(client, base, task, receipt, key=_KEY):
    return client.post(
        f"{base}/{receipt}/revoke", json={"task_id": task},
        headers={"Origin": _ORIGIN, "Idempotency-Key": key},
    )


def state(client, task, shown):
    with client.app.state.database.session() as session:
        run = session.get(AgentRunRow, shown["source_run_id"])
        project = session.get(ResearchTaskRow, task)
        return (
            *(session.scalar(text(f"SELECT count(*) FROM {table}")) for table in (
                "agent_theory_plan_confirmation_receipts", "theory_decision_drafts",
                "theory_decision_sets", "confirmed_theory_plans",
            )),
            project.version,
            project.current_theory_plan_id,
            _JOURNAL in run.request_snapshot,
        )


@pytest.fixture
def prepared(chat, monkeypatch):
    client = chat[0]
    settings = client.app.state.settings
    monkeypatch.setattr(settings, _B_ENABLED, True)
    monkeypatch.setattr(settings, _C_ENABLED, True)
    base, task = receipts.paths(chat)
    shown = receipts.display(chat, monkeypatch, "application")
    capability = client.get(base + "/capability", params={"task_id": task})
    assert capability.json() == {"enabled": True, "apply_enabled": True}
    issued = receipts.issue(client, base, task, shown, _KEY)
    assert issued.status_code == 201, issued.text
    return client, base, task, shown, issued.json()["receipt_id"]


def assert_denied(response, status=409, code="conflict"):
    receipts.check_error(response, status, code)
    assert _JOURNAL not in response.text
    assert "作为主要解释视角" not in response.text


def test_b_only_is_one_receipt_zero_formal_plans_and_c_has_separate_flag(chat, monkeypatch):
    client = chat[0]
    settings = client.app.state.settings
    base, task = receipts.paths(chat)
    shown = receipts.display(chat, monkeypatch, "b-only")
    assert client.get(base + "/capability", params={"task_id": task}).json() == {"enabled": False}
    assert_denied(apply(client, base, task, uuid4()), 404, "not_found")
    monkeypatch.setattr(settings, _C_ENABLED, True)
    assert_denied(apply(client, base, task, uuid4()), 404, "not_found")  # B also required
    monkeypatch.setattr(settings, _C_ENABLED, False)
    monkeypatch.setattr(settings, _B_ENABLED, True)
    issued = receipts.issue(client, base, task, shown, _KEY)
    assert issued.status_code == 201, issued.text
    assert client.get(base + "/capability", params={"task_id": task}).json() == {"enabled": True}
    assert_denied(apply(client, base, task, issued.json()["receipt_id"]), 404, "not_found")
    assert state(client, task, shown)[:4] == (1, 0, 0, 0)


def test_real_apply_and_retry_writes_one_formal_plan_and_replays_with_no_dml(
    prepared, monkeypatch,
):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    model_calls = []

    def no_agent():
        model_calls.append(True)
        raise AssertionError("receipt application is not a model turn")

    with monkeypatch.context() as mp:
        mp.setattr(client.app.state, "disciplinary_agent_scope", no_agent)
        first = apply(client, base, task, receipt)
        assert first.status_code == 201, first.text
        statements = []
        engine = client.app.state.database.engine

        def capture(_conn, _cursor, statement, *_):
            statements.append(statement.split()[0].upper())

        event.listen(engine, "before_cursor_execute", capture)
        try:
            replay = apply(client, base, task, receipt)
        finally:
            event.remove(engine, "before_cursor_execute", capture)

    assert model_calls == []
    assert replay.status_code == 200 and replay.json() == first.json()
    assert {"INSERT", "UPDATE", "DELETE"}.isdisjoint(statements)
    assert first.headers["cache-control"] == "no-store"
    assert set(first.json()) == {"receipt_id", "theory_plan_id"}
    assert first.json()["receipt_id"] == receipt
    plan_id = first.json()["theory_plan_id"]
    assert state(client, task, shown) == (1, 1, 1, 1, before[4] + 2, plan_id, True)
    response = client.get(f"/api/theory-plans/{plan_id}")
    assert response.status_code == 200
    assert response.json()["use_assignments"][0]["responsibility"] == (
        "解释社区流动与互助变化的机制"
    )
    conversation = client.get(base.rsplit("/", 1)[0])
    assert conversation.status_code == 200 and _JOURNAL not in conversation.text
    assert shown["source_run_id"] in conversation.text


def test_scope_origin_and_key_cannot_be_supplied_by_model_or_other_user(prepared):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    with receipts.local_client(client.app) as anonymous:
        assert_denied(apply(anonymous, base, task, receipt), 401, "unauthenticated")
        created = anonymous.post(
            "/api/session/register",
            json={"email": "r32c-other@example.com", "password": "synth-password"},
            headers={"Idempotency-Key": "r32c-register-other"},
        )
        assert created.status_code == 201
        assert_denied(apply(anonymous, base, task, receipt), 404, "not_found")
    assert_denied(apply(client, base, str(uuid4()), receipt), 404, "not_found")
    assert_denied(apply(client, base, task, str(uuid4())), 404, "not_found")
    assert_denied(apply(client, base, task, receipt, "different-action-key"),
                  409, "idempotency_conflict")
    assert_denied(apply(client, base, task, receipt, origin=None), 403, "forbidden")
    assert_denied(apply(client, base, task, receipt, origin="http://localhost:5173"),
                  403, "forbidden")
    assert_denied(apply(client, base, task, receipt, contents={
        "task_id": task, "receipt_id": receipt, "match_snapshot_version": 1,
    }), 422, "validation_error")
    assert_denied(client.post(
        f"{base}/{receipt}/apply", json={"task_id": task},
        headers=[("Origin", _ORIGIN), ("Idempotency-Key", _KEY), ("Idempotency-Key", _KEY)],
    ), 422, "validation_error")
    assert state(client, task, shown) == before


def test_nonloopback_and_real_runtime_remain_off(prepared, monkeypatch):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    cookies = dict(client.cookies)
    for target, peer, headers in (
        ("https://model.example.invalid", ("127.0.0.1", 80), {}),
        (_ORIGIN, ("192.0.2.3", 80), {}),
        (_ORIGIN, ("127.0.0.1", 80), {"X-Forwarded-For": "127.0.0.1"}),
    ):
        with TestClient(client.app, base_url=target, client=peer,
                        cookies=cookies, headers=headers) as other:
            cap = other.get(base + "/capability", params={"task_id": task})
            assert cap.status_code == 200 and "apply_enabled" not in cap.json()
            assert_denied(apply(other, base, task, receipt, origin=target), 404, "not_found")
    for name, value in (("runtime_mode", "base"), ("runtime_mode", "sft"),
                        ("model_api_key", SecretStr("isolated-not-used"))):
        with monkeypatch.context() as mp:
            mp.setattr(client.app.state.settings, name, value)
            assert_denied(apply(client, base, task, receipt), 404, "not_found")
    assert state(client, task, shown) == before


def test_apply_revalidates_the_session_inside_the_transaction(prepared, monkeypatch):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    use_case = client.app.state.theory_plan_receipt_application
    original = use_case.apply

    def expire_after_auth(scope, session_id, receipt_id, idempotency_key):
        with client.app.state.database.session() as session:
            session.execute(
                update(UserSessionRow).where(UserSessionRow.session_id == str(session_id))
                .values(revoked_at=text("CURRENT_TIMESTAMP"))
            )
        return original(scope, session_id, receipt_id, idempotency_key)

    monkeypatch.setattr(use_case, "apply", expire_after_auth)
    assert_denied(apply(client, base, task, receipt), 401, "unauthenticated")
    assert state(client, task, shown) == before


@pytest.mark.parametrize("drift", ["newer-display", "match-version", "release-hash", "trace-bytes"])
def test_changed_source_version_or_materialized_content_cannot_apply(
    chat, prepared, monkeypatch, drift,
):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    if drift == "newer-display":
        newer = receipts.display(chat, monkeypatch, "superseded")
        assert newer["proposal_hash"] == shown["proposal_hash"]
        assert newer["source_run_id"] != shown["source_run_id"]
    else:
        with client.app.state.database.session() as session:
            if drift == "match-version":
                session.execute(
                    update(MatchRunRow).where(MatchRunRow.match_run_id == shown["match_run_id"])
                    .values(version=MatchRunRow.version + 1)
                )
            elif drift == "release-hash":
                session.execute(
                    update(KnowledgeReleaseRow)
                    .where(
                        KnowledgeReleaseRow.knowledge_release_id == shown["knowledge_release_id"]
                    )
                    .values(content_hash="changed-synthetic-release"),
                )
            else:
                run = session.get(AgentRunRow, shown["source_run_id"])
                trace = deepcopy(run.tool_summary)
                proposal = next(
                    x for x in trace
                    if x["tool"] == "propose_theory_plan" and x["phase"] == "finished"
                )
                proposal["output"]["content"]["decisions"][0]["reason"] = "不同内容"
                run.tool_summary = trace
    assert_denied(apply(client, base, task, receipt))
    assert state(client, task, shown) == before


@pytest.mark.parametrize("revoke_first", [True, False])
def test_revoke_same_action_is_idempotent_and_never_retracts_committed_plan(
    prepared, revoke_first,
):
    client, base, task, shown, receipt = prepared
    if not revoke_first:
        committed = apply(client, base, task, receipt)
        assert committed.status_code == 201, committed.text
    before = state(client, task, shown)
    assert_denied(withdraw(client, base, task, receipt, "incorrect-revoke-key"),
                  409, "idempotency_conflict")
    removed = withdraw(client, base, task, receipt)
    again = withdraw(client, base, task, receipt)
    assert removed.status_code == 200 and removed.json()["revoked_at"] is not None
    assert removed.json() == again.json()
    assert_denied(apply(client, base, task, receipt))
    assert state(client, task, shown) == before
    if not revoke_first:
        plan_id = committed.json()["theory_plan_id"]
        assert client.get(f"/api/theory-plans/{plan_id}").status_code == 200


def test_atomic_precommit_exception_rolls_back_plan_draft_task_and_private_journal(
    prepared, monkeypatch,
):
    client, base, task, shown, receipt = prepared
    before = state(client, task, shown)
    original = SqliteTheoryPlanReceiptApplicationStore.record_application

    def fail_after_last_write(store, *args, **kw):
        original(store, *args, **kw)
        assert store._session.in_transaction()
        raise RuntimeError("synthetic loss before SQL commit")

    with monkeypatch.context() as mp:
        mp.setattr(
            SqliteTheoryPlanReceiptApplicationStore, "record_application", fail_after_last_write,
        )
        with receipts.local_client(client.app, cookies=dict(client.cookies),
                                   raise_server_exceptions=False) as failed:
            assert apply(failed, base, task, receipt).status_code == 500
    assert state(client, task, shown) == before
    assert apply(client, base, task, receipt).status_code == 201
    assert state(client, task, shown)[:4] == (1, 1, 1, 1)


def test_postcommit_response_loss_reads_the_real_result(prepared):
    client, base, task, shown, receipt = prepared

    async def lost_response(scope, receive, send):
        async def disconnect(message):
            if message["type"] == "http.response.start":
                raise ConnectionError("synthetic lost answer after real commit")
            await send(message)

        await client.app(scope, receive, disconnect)

    with receipts.local_client(
        lost_response, cookies=dict(client.cookies), raise_server_exceptions=False,
    ) as losing_connection:
        assert apply(losing_connection, base, task, receipt).status_code == 500
    stored = state(client, task, shown)
    assert stored[:4] == (1, 1, 1, 1) and stored[6]
    retry = apply(client, base, task, receipt)
    assert retry.status_code == 200 and retry.json()["theory_plan_id"] == stored[5]
    assert state(client, task, shown) == stored


def test_parallel_same_action_cannot_commit_two_formal_plans(prepared):
    client, base, task, shown, receipt = prepared
    barrier = Barrier(2)
    cookies = dict(client.cookies)

    def contender(_):
        with receipts.local_client(client.app, cookies=cookies) as other:
            barrier.wait(timeout=8)
            result = apply(other, base, task, receipt)
            return result.status_code, result.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        one, two = tuple(pool.map(contender, (0, 1)))
    assert sorted((one[0], two[0])) == [200, 201], (one, two)
    assert one[1] == two[1]
    assert state(client, task, shown)[:4] == (1, 1, 1, 1)


def _human_draft(client, chat, shown, *, independently_changed=False):
    match = client.get(f"/api/match-runs/{shown['match_run_id']}").json()
    assert match["version"] == shown["match_snapshot_version"]
    all_candidates = client.get(
        f"/api/match-runs/{shown['match_run_id']}/candidates", params={"limit": 8},
    )
    assert all_candidates.status_code == 200, all_candidates.text
    versions = {x["candidate_id"]: x["version"] for x in all_candidates.json()["candidates"]}
    payload = deepcopy(chat[3])
    if independently_changed:
        payload["decisions"][0]["reason"] = "工作台的人工作出了另外的决定"
    for item in payload["decisions"]:
        item["candidate_version"] = versions[item["candidate_id"]]
        item.setdefault("related_candidate_ids", [])
    common = {
        "expected_match_run_version": shown["match_snapshot_version"],
        "completion_basis": match["completion_basis"],
        **payload,
    }
    match_path = f"/api/match-runs/{shown['match_run_id']}"
    saved = client.put(
        match_path + "/decision-draft", json={**common, "expected_draft_version": 0},
        headers={"Idempotency-Key": "explicit-human-draft"},
    )
    assert saved.status_code == 200, saved.text
    return saved.json()


def _human_confirm(client, draft, shown):
    decisions = client.post(
        f"/api/match-runs/{shown['match_run_id']}/decisions",
        json={
            "expected_match_run_version": shown["match_snapshot_version"],
            "expected_draft_version": draft["version"],
            "completion_basis": draft["completion_basis"],
            "decisions": draft["decisions"],
            "use_assignments": draft["use_assignments"],
            "relations": draft["relations"],
        },
        headers={"Idempotency-Key": "explicit-human-decisions"},
    )
    assert decisions.status_code == 200, decisions.text
    saved = decisions.json()
    return client.post(
        f"/api/decision-sets/{saved['decision_set_id']}/confirm",
        json={"expected_decision_set_version": saved["version"]},
        headers={"Idempotency-Key": "explicit-workbench-confirm"},
    )


def test_human_workbench_preserves_an_independent_draft_and_legitimate_confirmation(
    chat, prepared,
):
    client, base, task, shown, receipt = prepared
    admitted = _human_draft(client, chat, shown, independently_changed=True)
    before = state(client, task, shown)
    assert_denied(apply(client, base, task, receipt))
    assert state(client, task, shown) == before
    human = _human_confirm(client, admitted, shown)
    assert human.status_code == 200, human.text
    assert state(client, task, shown)[:4] == (1, 1, 1, 1)
    assert_denied(apply(client, base, task, receipt))
    assert not state(client, task, shown)[6]


def _legacy_sse(
    chat, monkeypatch, *, key, calls, fail=False, requests=None, tool="save_confirmed_theory_plan",
):
    plan = iter(calls)

    async def model(_messages, info):
        if requests is not None:
            requests.append({
                "instructions": info.instructions,
                "tools": {item.name: item.parameters_json_schema for item in info.function_tools},
            })
        pending = next(plan, None)
        if pending is not None:
            yield {0: DeltaToolCall(
                name=tool, json_args=json.dumps(pending),
                tool_call_id="legacy-save",
            )}
        elif fail:
            raise RuntimeError("synthetic legacy SSE interruption")
        else:
            yield "本轮合成回答。"

    client, _, conversation, _ = chat
    runner = PydanticAIKnowledgeRunner(
        base_url="https://never-called.example.invalid/v1", api_key="synthetic",
        model="synthetic", timeout_seconds=1,
    )
    original = client.app.state.disciplinary_agent_scope

    @contextmanager
    def scope(*args, **kw):
        with (original(*args, **kw) as agent, runner._agent.override(
            model=FunctionModel(stream_function=model),
        )):
            agent._runner = runner
            yield agent

    with monkeypatch.context() as mp:
        mp.setattr(client.app.state, "disciplinary_agent_scope", scope)
        response = client.post(
            "/api/agent/turns", headers={"Idempotency-Key": key},
            json={
                "conversation_id": str(conversation), "workspace": "research", "message": "确认",
            },
        )
    assert response.status_code == 200
    return [
        (block[7:].split("\ndata: ", 1)[0], json.loads(block.split("\ndata: ", 1)[1]))
        for block in response.text.split("\n\n")
        if block.startswith("event: ") and "\ndata: " in block
    ]


@pytest.mark.parametrize("resume", [False, True])
def test_live_or_resumed_c_omits_legacy_provider_surface_and_cannot_write(
    chat, prepared, monkeypatch, resume,
):
    client, _base, task, shown, _receipt = prepared
    before = state(client, task, shown)
    legacy_tool = "save_confirmed_theory_plan"
    key = "legacy-sse-original-request"
    source_history = {
        "tool": legacy_tool, "phase": "finished",
        "input": {"plan_id": "historical-confirmation-parameters"},
        "output": {"status": "confirmed"},
    }
    read_history = {
        "tool": "get_research_workflow_state", "phase": "finished",
        "input": {}, "output": {"status": "checkpoint-read-preserved"},
    }
    if resume:
        monkeypatch.setattr(client.app.state.settings, _C_ENABLED, False)
        before_resume = []
        initial = _legacy_sse(
            chat, monkeypatch, key=key, calls=(), fail=True, requests=before_resume,
        )
        assert projection._complete(initial) is None
        assert legacy_tool in before_resume[0]["tools"]
        with client.app.state.database.session() as session:
            existing = session.scalars(select(AgentRunRow).where(
                AgentRunRow.idempotency_key == key,
            )).one()
            assert existing.status == "failed"
            existing.tool_summary = [source_history, read_history]
        monkeypatch.setattr(client.app.state.settings, _C_ENABLED, True)
    provider = []
    events = _legacy_sse(
        chat, monkeypatch, key=key, calls=[{
            "plan_id": shown["proposal_id"], "content_hash": shown["proposal_hash"], **chat[3],
        }], requests=provider,
    )
    assert projection._complete(events)
    assert provider
    for request in provider:
        assert legacy_tool not in request["tools"]
        assert {"propose_theory_plan", "get_research_workflow_state"} <= request["tools"].keys()
        assert legacy_tool not in request["instructions"]
        assert "原样内容传给" not in request["instructions"]
        assert "当前任务已保存的 theory_plan_id" in request["instructions"]
        assert "historical-confirmation-parameters" not in request["instructions"]
    if resume:
        assert "checkpoint-read-preserved" in provider[0]["instructions"]
    assert not any(body.get("tool") == legacy_tool for _, body in events)
    assert state(client, task, shown) == before
    if resume:
        with client.app.state.database.session() as session:
            runs = session.scalars(select(AgentRunRow).where(
                AgentRunRow.idempotency_key == key,
            )).all()
            assert len(runs) == 1 and runs[0].status == "completed"
            assert source_history in runs[0].tool_summary
            assert read_history in runs[0].tool_summary


def test_provider_scope_changes_only_the_legacy_function_and_confirmation_prompt(chat, monkeypatch):
    client = chat[0]
    settings = client.app.state.settings
    samples = {}
    for label, issue_enabled, apply_enabled in (
        ("off", False, False), ("b", True, False), ("c", True, True), ("off-again", False, False),
    ):
        monkeypatch.setattr(settings, _B_ENABLED, issue_enabled)
        monkeypatch.setattr(settings, _C_ENABLED, apply_enabled)
        requests = []
        events = _legacy_sse(
            chat, monkeypatch, key=f"surface-{label}-provider", calls=(), requests=requests,
        )
        assert projection._complete(events)
        assert len(requests) == 1
        samples[label] = requests[0]

    assert samples["off"] == samples["b"] == samples["off-again"]
    old_tools = dict(samples["off"]["tools"])
    old_save = old_tools.pop("save_confirmed_theory_plan")
    assert set(old_save["properties"]) == {
        "plan_id", "content_hash", "decisions", "use_assignments", "relations",
    }
    assert samples["c"]["tools"] == old_tools
    assert "原样内容传给save_confirmed_theory_plan" in samples["off"]["instructions"]
    assert "原样内容传给" not in samples["c"]["instructions"]
    old_system, new_system = (samples[label]["instructions"] for label in ("off", "c"))
    assert old_system.split("用户在之后的聊天消息确认时", 1)[0] == new_system.split(
        "由用户在所见方案上明确确认", 1,
    )[0]
    assert old_system.split("创建草案必须一次提供", 1)[1] == new_system.split(
        "创建草案必须一次提供", 1,
    )[1]
    assert receipts.db_counts(client.app) == (0, 0, 0)


def test_get_committed_state_is_readonly_and_direct_legacy_write_guard_remains(
    chat, prepared, monkeypatch,
):
    client, base, task, shown, receipt = prepared
    old_args = {
        "plan_id": shown["proposal_id"], "content_hash": shown["proposal_hash"], **chat[3],
    }
    before = state(client, task, shown)
    # The use-case defense is independent of provider filtering and also
    # protects other in-process callers of the old writer.
    with client.app.state.disciplinary_agent_scope() as agent:
        workflow = agent._tools_factory()._workflow
        refused = workflow.save_theory_plan(
            user_id=chat[1], conversation_id=chat[2], agent_run_id=UUID(shown["source_run_id"]),
            **old_args,
        )
        assert refused["error"] == "human_theory_plan_receipt_required"
    assert state(client, task, shown) == before
    saved = apply(client, base, task, receipt)
    assert saved.status_code == 201
    expected = saved.json()["theory_plan_id"]
    after = state(client, task, shown)
    provider = []
    events = _legacy_sse(
        chat, monkeypatch, key="provider-read-exact-committed-state", calls=[{}],
        tool="get_research_workflow_state", requests=provider,
    )
    assert projection._complete(events)
    read = next(body["output"] for name, body in events if
                name == "tool_finished" and body["tool"] == "get_research_workflow_state")
    assert read["theory_plan_id"] == expected
    assert read["status"] == "theory_plan_confirmed"
    assert set(read).isdisjoint({"receipt_id", "idempotency_key", "pending_theory_plan"})
    assert all("save_confirmed_theory_plan" not in request["tools"] for request in provider)
    assert state(client, task, shown) == after


def test_disabled_c_keeps_legacy_client_behavior(chat, monkeypatch):
    client = chat[0]
    shown = receipts.display(chat, monkeypatch, "pre-c-legacy")
    _, task = receipts.paths(chat)
    events = _legacy_sse(
        chat, monkeypatch, key="legacy-compatible-off", calls=[{
            "plan_id": shown["proposal_id"], "content_hash": shown["proposal_hash"], **chat[3],
        }],
    )
    assert any(
        name == "tool_finished" and body["tool"] == "save_confirmed_theory_plan"
        and body["output"]["status"] == "confirmed" for name, body in events
    )
    assert state(client, task, shown)[:4] == (0, 1, 1, 1)


def test_c_racing_independent_human_workbench_has_only_one_formal_result(
    chat, prepared, monkeypatch,
):
    client, base, task, shown, receipt = prepared
    draft = _human_draft(client, chat, shown)
    human_decisions = client.post(
        f"/api/match-runs/{shown['match_run_id']}/decisions",
        json={
            "expected_match_run_version": shown["match_snapshot_version"],
            "expected_draft_version": draft["version"],
            "completion_basis": draft["completion_basis"],
            "decisions": draft["decisions"], "use_assignments": draft["use_assignments"],
            "relations": draft["relations"],
        },
        headers={"Idempotency-Key": "human-decisions-before-race"},
    )
    assert human_decisions.status_code == 200, human_decisions.text
    decided = human_decisions.json()
    c_saved = Event()
    human_reading = Event()
    c_completed = Event()
    cookies = dict(client.cookies)
    engine = client.app.state.database.engine
    original = SqliteTheoryPlanReceiptApplicationStore.record_application

    def synchronize(store, *args, **kwargs):
        original(store, *args, **kwargs)
        c_saved.set()
        assert human_reading.wait(5)

    def observe_actual_human_read(_conn, _cursor, statement, parameters, *_):
        if (
            c_saved.is_set()
            and "FROM theory_decision_sets" in statement
            and decided["decision_set_id"] in str(parameters)
        ):
            human_reading.set()
            assert c_completed.wait(5)

    def apply_c():
        try:
            with receipts.local_client(client.app, cookies=cookies) as worker:
                return apply(worker, base, task, receipt)
        finally:
            c_completed.set()

    def confirm_human():
        assert c_saved.wait(5)
        with receipts.local_client(client.app, cookies=cookies) as worker:
            return worker.post(
                f"/api/decision-sets/{decided['decision_set_id']}/confirm",
                json={"expected_decision_set_version": decided["version"]},
                headers={"Idempotency-Key": "simultaneous-workbench-human-action"},
            )

    monkeypatch.setattr(SqliteTheoryPlanReceiptApplicationStore, "record_application", synchronize)
    event.listen(engine, "before_cursor_execute", observe_actual_human_read)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            c_done = pool.submit(apply_c)
            human_done = pool.submit(confirm_human)
            c, human = c_done.result(timeout=12), human_done.result(timeout=12)
    finally:
        event.remove(engine, "before_cursor_execute", observe_actual_human_read)
    assert human_reading.is_set()
    assert c.status_code == 201, c.text
    assert human.status_code == 200, human.text
    assert c.json()["theory_plan_id"] == human.json()["theory_plan_id"]
    assert state(client, task, shown)[:4] == (1, 1, 1, 1)


@pytest.mark.parametrize("after_commit", [False, True])
def test_personal_material_authority_is_rechecked_on_apply_and_replay(prepared, after_commit):
    client, base, task, shown, receipt = prepared
    if after_commit:
        applied = apply(client, base, task, receipt)
        assert applied.status_code == 201, applied.text
    before = state(client, task, shown)
    material = client.post(
        f"/api/research-tasks/{task}/materials",
        data={"material_kind": "field_note"},
        files={"file": ("synthetic.txt", b"isolated material changed", "text/plain")},
        headers={"Idempotency-Key": "changed-personal-material"},
    )
    assert material.status_code == 201, material.text
    assert_denied(apply(client, base, task, receipt))
    assert state(client, task, shown) == before
