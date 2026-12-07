"""SDK contracts for the runner's independently owned document tool family."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart, ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

from qunxue_api.adapters.research_agent import sdk_document_tools
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner

_READ = "read_research_document"
_REVISE = "propose_document_revision"
_CREATE = "propose_document_creation"
_FAMILY = (_READ, _REVISE, _CREATE)
_REQUIRED = {
    _READ: ["document_id"],
    _REVISE: ["replacement_content", "rationale"],
    _CREATE: ["title", "sections", "rationale"],
}
_FRAMEWORK_KEYS = (
    "research_question", "research_object_and_field", "theoretical_perspective",
    "core_concepts", "mechanisms", "questions_or_hypotheses", "methodology",
    "sample_and_sources", "analysis_steps", "ethics", "limitations", "evidence_gaps",
)
_PAYLOADS = {
    _READ: {"document_id": "fixture-document"},
    _REVISE: {
        "document_id": "fixture-document", "expected_version": 2, "section_id": "research_question",
        "replacement_content": "Proposed text", "rationale": "Make the claim more cautious",
    },
    _CREATE: {
        "title": "Fixture research framework",
        "sections": [
            {"section_id": key, "key": key, "title": key, "content": f"Draft {key}"}
            for key in _FRAMEWORK_KEYS
        ],
        "rationale": "Based on the confirmed plan",
    },
}


def _runner():
    return PydanticAIKnowledgeRunner(
        base_url="https://model.invalid/v1",
        api_key="test-fixture",
        model="fixture",
        timeout_seconds=5,
    )


def _tools(*, enabled=True, receipt_managed=False, **callbacks):
    return SimpleNamespace(
        release=SimpleNamespace(knowledge_release_id="fixture-release"),
        evidence={},
        research_document_tools_enabled=enabled,
        theory_plan_requires_human_receipt=receipt_managed,
        **callbacks,
    )


@pytest.mark.parametrize(
    ("enabled", "receipt_managed", "callbacks", "visible"),
    [
        (False, False, _FAMILY, ()),
        (True, False, _FAMILY, _FAMILY),
        (True, True, _FAMILY, _FAMILY),
        (True, True, (_READ, _CREATE), (_READ, _CREATE)),
    ],
)
def test_document_sdk_exposes_only_scoped_callbacks_in_original_order(
    enabled, receipt_managed, callbacks, visible
):
    tools = _tools(
        enabled=enabled, receipt_managed=receipt_managed, **{name: Mock() for name in callbacks}
    )
    runner = _runner()

    def model(_messages, info):
        definitions = [item for item in info.function_tools if item.name in _FAMILY]
        assert [item.name for item in definitions] == list(visible)
        for item in definitions:
            assert item.parameters_json_schema["required"] == _REQUIRED[item.name]
            assert not item.sequential
        return ModelResponse(parts=[TextPart("Fixture response")])

    with runner._agent.override(model=FunctionModel(model)):
        assert runner.run(prompt="Fixture research task", conversation=(), tools=tools).answer
    for name in callbacks:
        getattr(tools, name).assert_not_called()


@pytest.mark.parametrize(
    ("tool", "case", "phase"),
    [
        (_READ, "success", "finished"),
        (_READ, "error", "finished"),
        (_READ, "exception", "failed"),
        (_REVISE, "success", "finished"),
        (_REVISE, "error", "finished"),
        (_REVISE, "exception", "failed"),
        (_REVISE, "replay", "finished"),
        (_CREATE, "success", "finished"),
        (_CREATE, "error", "failed"),
        (_CREATE, "exception", "failed"),
        (_CREATE, "replay", "finished"),
    ],
)
def test_document_sdk_trace_receipt_errors_and_completed_replay(tool, case, phase):
    runner = _runner()
    payload = _PAYLOADS[tool]
    sections = [{"section_id": "research_question", "content": "Existing text"}]
    compact = {
        "document_id": "fixture-document",
        "proposal_id": "fixture-proposal",
        "status": "pending",
        "requires_user_approval": True,
    }
    returned = (
        {"document_id": "fixture-document", "version": 2, "knowledge_release_id": "fixture-release",
         "sections": sections}
        if tool == _READ else {**compact, "before_content": "Existing text", "sections": sections}
    )
    if case == "error":
        returned = {"error": "fixture_policy_result", "document_id": "fixture-document"}
    callback = Mock(return_value=returned)
    if case == "exception":
        callback.side_effect = RuntimeError("internal fixture details")
    tools = _tools(receipt_managed=case == "replay", **{tool: callback})
    if case == "replay":
        tools.agent_run_checkpoint = {
            "tool_summary": [
                {"tool": tool, "phase": "finished", "input": payload, "output": returned}
            ]
        }
    returns = []

    async def model_stream(messages, _info):
        received = [
            part for message in messages for part in message.parts
            if isinstance(part, ToolReturnPart)
        ]
        if not received:
            yield {0: DeltaToolCall(
                name=tool, json_args=json.dumps(payload), tool_call_id="document-call"
            )}
        else:
            (ret,) = received
            assert (ret.tool_name, ret.tool_call_id) == (tool, "document-call")
            returns.append(ret.content)
            yield "Fixture response"

    events = []
    deltas = []
    with runner._agent.override(model=FunctionModel(stream_function=model_stream)):
        result = runner.run_stream(
            prompt="Fixture research task", conversation=(), tools=tools,
            on_delta=deltas.append, on_tool_event=events.append,
        )

    assert result.answer == "".join(deltas) == "Fixture response"
    if case == "replay":
        callback.assert_not_called()
    elif tool == _READ:
        callback.assert_called_once_with(payload["document_id"])
    else:
        callback.assert_called_once_with(**payload)

    assert [(item.tool, item.call_id, item.phase, item.input) for item in events] == [
        (tool, "document-call", "started", payload),
        (tool, "document-call", phase, payload),
    ]
    terminal = events[-1]
    if tool == _READ and case != "exception":
        assert terminal.output == {
            "document_id": returned.get("document_id"),
            "version": returned.get("version"),
            "knowledge_release_id": returned.get("knowledge_release_id"),
            "section_count": len(returned.get("sections", [])),
            "error": returned.get("error"),
        }
        assert returns == [returned]
    elif case == "exception":
        expected_error = (
            "research_document_unavailable"
            if tool == _READ else "research_document_proposal_unavailable"
        )
        assert returns[0]["error"] == expected_error
        assert terminal.error == (
            "research_document_read_failed"
            if tool == _READ else "research_document_proposal_failed"
        )
        assert "internal fixture details" not in repr((events, returns))
    else:
        assert terminal.output == returned  # Human review receives the full returned proposal.
        assert returns == [returned if case == "error" else compact]


def test_document_sdk_has_no_reverse_runner_or_private_adapter_import():
    assert sdk_document_tools.__file__ is not None
    tree = ast.parse(Path(sdk_document_tools.__file__).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            source = node.module or ""
            names = [alias.name for alias in node.names]
            assert not source.endswith("pydantic_runner")
            assert "pydantic_runner" not in names
            if node.level or source.startswith("qunxue_api."):
                assert all(not name.startswith("_") for name in names)
        elif isinstance(node, ast.Import):
            assert all(not alias.name.endswith("pydantic_runner") for alias in node.names)
