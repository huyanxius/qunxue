import json
import socket
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import pytest
import test_agent_theory_chat_confirmation as existing
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from sqlalchemy import func, select, text, update

from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.adapters.research_agent.theory_presentation_tools import (
    ResearchToolsWithTheoryPresentation,
)
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentRunRow
from qunxue_api.adapters.sqlite.agent_theory_presentation import (
    _SNAPSHOT_KEY,
    SqliteTheoryPlanPresentations,
)
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.theory_matching_model import MatchRunRow
from qunxue_api.bootstrap import create_app

_FIELD = "theory_plan_presentation"


@pytest.fixture
def chat(client, monkeypatch):
    original_connect = socket.socket.connect

    def local_only(sock, address):
        if sock.family in {socket.AF_INET, socket.AF_INET6}:
            raise AssertionError("Agent projection fixtures never dial a remote address")
        return original_connect(sock, address)

    monkeypatch.setattr(socket.socket, "connect", local_only)
    return existing.research_chat.__wrapped__(client)


def _stream(
    chat,
    monkeypatch,
    *,
    key,
    propose=False,
    answer="请核对合成方案。",
    fail=False,
    extra=None,
):
    client, _, conversation_id, proposal = chat
    calls = [proposal] if propose else []
    model_starts = []

    async def stream(_messages, _info):
        model_starts.append(True)
        if calls:
            payload = calls.pop()
            yield {
                0: DeltaToolCall(
                    name="propose_theory_plan",
                    json_args=json.dumps(payload),
                    tool_call_id="synthetic-proposal",
                )
            }
        elif fail:
            raise RuntimeError("synthetic provider failed")
        else:
            yield answer

    runner = PydanticAIKnowledgeRunner(
        base_url="https://tool-projection.example.invalid/v1",
        api_key="synthetic",
        model="synthetic",
        timeout_seconds=1,
    )
    original = client.app.state.disciplinary_agent_scope

    @contextmanager
    def scope():
        with (
            original() as application,
            runner._agent.override(model=FunctionModel(stream_function=stream)),
        ):
            application._runner = runner
            yield application

    with monkeypatch.context() as mp:
        mp.setattr(client.app.state, "disciplinary_agent_scope", scope)
        response = client.post(
            "/api/agent/turns",
            headers={"Idempotency-Key": f"presentation-{key}"},
            json={
                "conversation_id": str(conversation_id),
                "workspace": "research",
                "message": "请提出一版方案",
                **(extra or {}),
            },
        )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    assert _SNAPSHOT_KEY not in response.text
    result = []
    for block in response.text.split("\n\n"):
        if block.startswith("event: ") and "\ndata: " in block:
            name, payload = block[7:].split("\ndata: ", 1)
            result.append((name, json.loads(payload)))
    return result, len(model_starts)


def _complete(events):
    return next(
        (data["conversation"]["turns"][-1] for name, data in events if name == "turn_completed"),
        None,
    )


def _get(chat, http=None):
    client, _, conversation, _ = chat
    response = (http or client).get(f"/api/agent/conversations/{conversation}")
    assert response.status_code == 200, response.text
    assert _SNAPSHOT_KEY not in response.text
    return response.json()["turns"]


def _run(chat, key):
    with chat[0].app.state.database.session() as db:
        return db.scalars(
            select(AgentRunRow).where(AgentRunRow.idempotency_key == f"presentation-{key}")
        ).one()


def _counts(chat):
    with chat[0].app.state.database.session() as db:
        return tuple(
            db.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one()
            for table in ("agent_theory_plan_confirmation_receipts", "confirmed_theory_plans")
        )


def test_projection_in_stream_refresh_replay_and_restart(chat, monkeypatch):
    events, model_starts = _stream(chat, monkeypatch, key="fresh", propose=True)
    completed = _complete(events)
    assert completed is not None
    assert all(_FIELD not in data for name, data in events if name != "turn_completed")
    assert model_starts >= 2
    proposal = next(
        d["output"]
        for kind, d in events
        if kind == "tool_finished" and d["tool"] == "propose_theory_plan"
    )
    reference = completed[_FIELD]
    stored = _run(chat, "fresh")
    internal = stored.request_snapshot[_SNAPSHOT_KEY]
    assert reference == {
        "proposal_id": proposal["plan_id"],
        "proposal_hash": proposal["content_hash"],
        "match_run_id": proposal["match_run_id"],
        "source_run_id": stored.run_id,
        "source_turn_id": completed["turn_id"],
        "match_snapshot_version": internal["match_snapshot_version"],
        "knowledge_release_id": internal["knowledge_release_id"],
    }
    with chat[0].app.state.database.session() as db:
        match = db.get(MatchRunRow, reference["match_run_id"])
        assert reference["match_snapshot_version"] == match.version
    assert completed["assistant"]["content"].endswith(proposal["display_text"])
    assert _get(chat)[-1][_FIELD] == reference
    replay, model_starts = _stream(chat, monkeypatch, key="fresh")
    assert model_starts == 0
    assert _complete(replay)[_FIELD] == reference
    assert _run(chat, "fresh").request_snapshot[_SNAPSHOT_KEY] == internal
    settings = chat[0].app.state.settings
    db = Database(settings.database_url)
    app = create_app(settings=settings, database=db, require_email_verification=False)
    try:
        with TestClient(app) as second_process:
            second_process.cookies.update(chat[0].cookies)
            assert _get(chat, second_process)[-1][_FIELD] == reference
    finally:
        db.engine.dispose()
    assert _counts(chat) == (0, 0)


def test_only_authenticated_owner_reads_the_projection(chat, monkeypatch):
    events, _ = _stream(chat, monkeypatch, key="owner", propose=True)
    assert _FIELD in _complete(events)
    path = f"/api/agent/conversations/{chat[2]}"
    with TestClient(chat[0].app) as another:
        assert another.get(path).status_code == 401
        register = another.post(
            "/api/session/register",
            json={"email": "separate-projection-owner@example.com", "password": "projection-123"},
            headers={"Idempotency-Key": "another-projection-user"},
        )
        assert register.status_code == 201
        refused = another.get(path)
        assert refused.status_code == 404 and _FIELD not in refused.text
    assert _FIELD in _get(chat)[-1]


def test_old_genuine_tool_trace_and_client_lookalike_do_not_create_a_projection(chat, monkeypatch):
    with monkeypatch.context() as mp:
        mp.setattr(SqliteTheoryPlanPresentations, "record_completed", lambda *a, **k: None)
        old, _ = _stream(chat, monkeypatch, key="old-instance", propose=True)
    turn = _complete(old)
    trace = next(
        t
        for t in turn["tool_traces"]
        if t["tool"] == "propose_theory_plan" and t["phase"] == "finished"
    )
    assert trace["output"]["status"] == "draft"
    assert _FIELD not in turn and _FIELD not in _get(chat)[-1]
    attempted, _ = _stream(
        chat,
        monkeypatch,
        key="ordinary-chat",
        answer=trace["output"]["display_text"],
        extra={_SNAPSHOT_KEY: trace["output"], _FIELD: trace["output"]},
    )
    assert _FIELD not in _complete(attempted)
    assert _SNAPSHOT_KEY not in _run(chat, "ordinary-chat").request_snapshot


def test_interrupted_output_cannot_be_backfilled_after_lease_reclaim(chat, monkeypatch):
    failed, _ = _stream(chat, monkeypatch, key="unfinished", propose=True, fail=True)
    assert _complete(failed) is None
    output = next(
        d["output"]
        for name, d in failed
        if name == "tool_finished" and d["tool"] == "propose_theory_plan"
    )
    first = _run(chat, "unfinished")
    assert first.status == "failed" and _SNAPSHOT_KEY not in first.request_snapshot
    resumed, _ = _stream(
        chat,
        monkeypatch,
        key="unfinished",
        answer="沿用模型旧文字。\n\n" + output["display_text"],
    )
    turn = _complete(resumed)
    second = _run(chat, "unfinished")
    assert first.run_id == second.run_id and first.lease_token != second.lease_token
    assert turn["assistant"]["content"].endswith(output["display_text"])
    assert any(item["output"] == output for item in turn["tool_traces"])
    assert _FIELD not in turn and _FIELD not in _get(chat)[-1]
    assert _SNAPSHOT_KEY not in second.request_snapshot


def test_nonterminal_lookalike_display_does_not_project(chat, monkeypatch):
    getter = ResearchToolsWithTheoryPresentation.theory_plan_display.fget

    def altered_display(tools):
        display = getter(tools)
        return display + "\n替换后的合成尾部" if display else display

    monkeypatch.setattr(
        ResearchToolsWithTheoryPresentation, "theory_plan_display", property(altered_display)
    )
    events, _ = _stream(chat, monkeypatch, key="modified", propose=True)
    turn = _complete(events)
    assert "替换后的合成尾部" in turn["assistant"]["content"]
    assert _FIELD not in turn and _SNAPSHOT_KEY not in _run(chat, "modified").request_snapshot
    assert _FIELD not in _get(chat)[-1]


@pytest.mark.parametrize("drift", ["expired-at-render", "match-advanced-before-completion"])
def test_only_current_match_and_unexpired_execution_publish(chat, monkeypatch, drift):
    capture = SqliteTheoryPlanPresentations.capture_render
    record = SqliteTheoryPlanPresentations.record_completed
    if drift == "expired-at-render":

        def expire(store, **payload):
            store._session.execute(
                update(AgentRunRow)
                .where(AgentRunRow.run_id == str(payload["run_id"]))
                .values(lease_expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            return capture(store, **payload)

        monkeypatch.setattr(SqliteTheoryPlanPresentations, "capture_render", expire)
    else:

        def advance(store, pending, *, turn_id):
            store._session.execute(
                update(MatchRunRow)
                .where(MatchRunRow.match_run_id == str(pending.value.match_run_id))
                .values(version=MatchRunRow.version + 1)
            )
            return record(store, pending, turn_id=turn_id)

        monkeypatch.setattr(SqliteTheoryPlanPresentations, "record_completed", advance)
    events, _ = _stream(chat, monkeypatch, key=drift, propose=True)
    assert _FIELD not in _complete(events) and _FIELD not in _get(chat)[-1]
    assert _SNAPSHOT_KEY not in _run(chat, drift).request_snapshot
    assert _counts(chat) == (0, 0)


def test_same_transaction_failure_rolls_back_marker_and_does_not_echo_detail(chat, monkeypatch):
    record = SqliteTheoryPlanPresentations.record_completed
    observed = []
    sentinel = "sensitive synthetic internal storage detail"

    def fail_after_record(store, pending, *, turn_id):
        record(store, pending, turn_id=turn_id)
        observed.append(
            store._session.scalar(
                select(func.json_type(AgentRunRow.request_snapshot, f"$.{_SNAPSHOT_KEY}")).where(
                    AgentRunRow.run_id == str(pending.value.source_run_id)
                )
            )
        )
        raise RuntimeError(sentinel)

    monkeypatch.setattr(SqliteTheoryPlanPresentations, "record_completed", fail_after_record)
    events, _ = _stream(chat, monkeypatch, key="rolled-back", propose=True)
    assert observed == ["object"]
    assert _complete(events) is None
    error = next(value for name, value in events if name == "turn_failed")
    assert error["code"] == "agent_unavailable"
    assert sentinel not in str(error)
    rolled_back = _run(chat, "rolled-back")
    assert rolled_back.status == "failed" and rolled_back.turn_id is None
    assert _SNAPSHOT_KEY not in rolled_back.request_snapshot
    assert all(_FIELD not in turn for turn in _get(chat))
    assert _counts(chat) == (0, 0)


def test_marker_from_another_completed_run_is_not_projected(chat, monkeypatch):
    first, _ = _stream(chat, monkeypatch, key="first", propose=True)
    second, _ = _stream(chat, monkeypatch, key="second", propose=True)
    assert _complete(first)[_FIELD]["proposal_id"] != _complete(second)[_FIELD]["proposal_id"]
    with chat[0].app.state.database.session() as db:
        row_a = db.get(AgentRunRow, _run(chat, "first").run_id)
        row_b = db.get(AgentRunRow, _run(chat, "second").run_id)
        row_b.request_snapshot = {
            **row_b.request_snapshot,
            _SNAPSHOT_KEY: row_a.request_snapshot[_SNAPSHOT_KEY],
        }
    turns = _get(chat)
    assert turns[-2][_FIELD] == _complete(first)[_FIELD]
    assert _FIELD not in turns[-1]
