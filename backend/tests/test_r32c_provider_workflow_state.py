"""Keep the old workflow snapshot in the audit, not in the controlled model context."""

import json
from contextlib import contextmanager

import pytest
import test_agent_theory_plan_confirmation_receipts as receipts
import test_agent_theory_plan_presentation as presentation
from pydantic_ai.messages import ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from sqlalchemy import select
from test_agent_theory_plan_receipt_application import apply, state

from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentRunRow

_READ = "get_research_workflow_state"
_SAVE = "save_confirmed_theory_plan"
_PENDING = "pending_theory_plan"
_B = "agent_theory_plan_confirmation_receipts_enabled"
_C = "agent_theory_plan_receipt_application_enabled"


@pytest.fixture
def chat(client, monkeypatch):
    with receipts.local_client(client.app) as local:
        yield presentation.chat.__wrapped__(local, monkeypatch)


def _mode(chat, monkeypatch, mode):
    settings = chat[0].app.state.settings
    monkeypatch.setattr(settings, _B, mode in {"B", "C"})
    monkeypatch.setattr(settings, _C, mode == "C")


def _turn(chat, monkeypatch, *, key, read=True, interrupt=False):
    client, _, conversation_id, _ = chat
    provider = []

    async def model(messages, info):
        provider.append((
            {definition.name for definition in info.function_tools},
            info.instructions,
            [
                part.content
                for message in messages
                for part in message.parts
                if isinstance(part, ToolReturnPart) and part.tool_name == _READ
            ],
        ))
        if read and len(provider) == 1:
            yield {0: DeltaToolCall(name=_READ, json_args="{}", tool_call_id="workflow-read")}
        elif interrupt:
            raise RuntimeError("synthetic interrupted workflow read")
        else:
            yield "本轮合成回答。"

    runner = PydanticAIKnowledgeRunner(
        base_url="https://synthetic.example.invalid/v1",
        api_key="synthetic",
        model="synthetic",
        timeout_seconds=1,
    )
    original = client.app.state.disciplinary_agent_scope

    @contextmanager
    def scope():
        with (
            original() as application,
            runner._agent.override(model=FunctionModel(stream_function=model)),
        ):
            application._runner = runner
            yield application

    with monkeypatch.context() as mp:
        mp.setattr(client.app.state, "disciplinary_agent_scope", scope)
        response = client.post(
            "/api/agent/turns",
            headers={"Idempotency-Key": key},
            json={
                "conversation_id": str(conversation_id),
                "workspace": "research",
                "message": "读取研究进度",
            },
        )
    assert response.status_code == 200, response.text
    events = []
    for block in response.text.split("\n\n"):
        if block.startswith("event: ") and "\ndata: " in block:
            name, payload = block[7:].split("\ndata: ", 1)
            events.append((name, json.loads(payload)))
    return events, provider


def _read_output(events):
    return next(
        event["output"] for kind, event in events
        if kind == "tool_finished" and event["tool"] == _READ
    )


def _stored_run(chat, key):
    with chat[0].app.state.database.session() as db:
        row = db.scalars(select(AgentRunRow).where(AgentRunRow.idempotency_key == key)).one()
        return row.run_id, row.status, row.tool_summary


def _compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def _provider_checkpoint(instructions):
    _, marker, tail = instructions.partition('\n{"partial_answer":')
    assert marker, "the real interrupted-run checkpoint should be present"
    checkpoint, _ = json.JSONDecoder().raw_decode(marker[1:] + tail)
    return checkpoint


@pytest.mark.parametrize("mode", ["off", "B", "C"])
def test_live_provider_projection_preserves_mounted_event_and_history(
    chat, monkeypatch, mode, record_property,
):
    _mode(chat, monkeypatch, mode)
    client = chat[0]
    _, task = receipts.paths(chat)
    shown = receipts.display(chat, monkeypatch, "live-provider-original")
    before = state(client, task, shown)
    events, provider = _turn(chat, monkeypatch, key="actual-live-provider-read")

    complete = presentation._complete(events)
    assert complete is not None
    event_output = _read_output(events)
    draft = event_output[_PENDING]
    assert draft["plan_id"] == shown["proposal_id"]
    assert draft["content_hash"] == shown["proposal_hash"]
    assert draft["content"] == chat[3]
    assert event_output["theory_plan_id"] is None
    assert len(provider) == 2
    assert all((_SAVE in tools) == (mode != "C") for tools, _, _ in provider)
    assert provider[0][2] == []
    assert len(provider[1][2]) == 1
    model_output = provider[1][2][0]
    record_property("event_read_utf8_bytes", len(_compact(event_output)))
    record_property("model_read_utf8_bytes", len(_compact(model_output)))
    expected = dict(event_output)
    if mode == "C":
        expected.pop(_PENDING)
    assert _compact(model_output) == _compact(expected)
    assert state(client, task, shown) == before
    turns = presentation._get(chat)
    assert turns[-2]["theory_plan_presentation"] == shown
    assert next(
        item["output"] for item in turns[-1]["tool_traces"]
        if item["tool"] == _READ and item["phase"] == "finished"
    ) == event_output


@pytest.mark.parametrize(("before_mode", "after_mode"), [
    ("off", "off"), ("B", "B"), ("B", "C"), ("C", "C"), ("C", "B"),
])
def test_same_key_resume_keeps_checkpoint_and_applies_current_model_policy(
    chat, monkeypatch, before_mode, after_mode,
):
    _mode(chat, monkeypatch, before_mode)
    client = chat[0]
    _, task = receipts.paths(chat)
    shown = receipts.display(chat, monkeypatch, "resume-provider-original")
    before = state(client, task, shown)
    key = "actual-provider-read-with-interruption"
    failed, original_provider = _turn(chat, monkeypatch, key=key, interrupt=True)
    assert presentation._complete(failed) is None
    event_output = _read_output(failed)
    assert event_output[_PENDING]["plan_id"] == shown["proposal_id"]
    old_expected = dict(event_output)
    if before_mode == "C":
        old_expected.pop(_PENDING)
    # The first provider had seen the read before the deliberate interruption.
    assert original_provider[-1][2] == [old_expected]
    run_id, status, saved = _stored_run(chat, key)
    assert status == "failed"
    assert next(
        item["output"] for item in saved if item["tool"] == _READ and item["phase"] == "finished"
    ) == event_output
    snapshot_bytes = _compact(saved)

    _mode(chat, monkeypatch, after_mode)
    resumed, provider = _turn(chat, monkeypatch, key=key, read=False)

    assert presentation._complete(resumed) is not None
    assert len(provider) == 1 and not provider[0][2]
    tools, instructions, _ = provider[0]
    assert (_SAVE in tools) == (after_mode != "C")
    expected_summary = json.loads(snapshot_bytes)
    if after_mode == "C":
        for item in expected_summary:
            if item["tool"] == _READ and item["phase"] == "finished":
                item["output"].pop(_PENDING)
    assert _compact(_provider_checkpoint(instructions)["tool_summary"]) == _compact(
        expected_summary
    )
    stored_id, final_status, stored = _stored_run(chat, key)
    assert stored_id == run_id
    assert final_status == "completed"
    assert _compact(stored[:len(saved)]) == snapshot_bytes
    assert not any(item["tool"] == _READ for item in stored[len(saved):])
    assert state(client, task, shown) == before


def test_receipt_then_real_human_application_preserves_formal_model_read(chat, monkeypatch):
    _mode(chat, monkeypatch, "B")
    client = chat[0]
    base, task = receipts.paths(chat)
    shown = receipts.display(chat, monkeypatch, "provider-human-source")
    key = "provider-human-confirm"
    issued = receipts.issue(client, base, task, shown, key)
    assert issued.status_code == 201, issued.text
    receipt = issued.json()["receipt_id"]
    assert state(client, task, shown)[:4] == (1, 0, 0, 0)
    assert apply(client, base, task, receipt, key).status_code == 404

    _mode(chat, monkeypatch, "C")
    first = apply(client, base, task, receipt, key)
    replay = apply(client, base, task, receipt, key)
    assert first.status_code == 201 and replay.status_code == 200
    assert first.json() == replay.json()
    plan_id = first.json()["theory_plan_id"]
    assert client.get(f"/api/theory-plans/{plan_id}").status_code == 200
    after = state(client, task, shown)
    assert after[:4] == (1, 1, 1, 1)
    events, provider = _turn(chat, monkeypatch, key="provider-reads-one-formal")
    event_output = _read_output(events)
    assert event_output["theory_plan_id"] == plan_id
    assert event_output["status"] == "theory_plan_confirmed"
    assert _PENDING not in event_output
    assert provider[-1][2] == [event_output]
    assert presentation._get(chat)[-2]["theory_plan_presentation"] == shown
    assert state(client, task, shown) == after
