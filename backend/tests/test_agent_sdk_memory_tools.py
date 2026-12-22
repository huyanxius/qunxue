"""Contract parity for the runner's SDK-owned memory family."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

from qunxue_api.adapters.research_agent import sdk_memory_tools
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.modules.agent_conversation import AgentToolEvent

_CONTEXT = "synthetic-memory-instructions"
_CHANGE = {
    "action": "remember",
    "scope": "project",
    "key": "writing_order",
    "content": "synthetic-memory-note",
    "expected_version": 9,
}


def _runner(*, direct_task=False):
    return PydanticAIKnowledgeRunner(
        base_url="https://model.invalid/v1",
        api_key="test-fixture",
        model="fixture",
        timeout_seconds=5,
        direct_task=direct_task,
    )


def _tools(memory, receipt_managed):
    return SimpleNamespace(
        memory=memory,
        release=SimpleNamespace(knowledge_release_id="memory-test"),
        evidence={},
        theory_plan_requires_human_receipt=receipt_managed,
    )


@pytest.mark.parametrize("receipt_managed", [False, True])
@pytest.mark.parametrize(
    ("context", "can_write", "choices"),
    [
        (None, False, []),
        (_CONTEXT, False, ["search_memory"]),
        ("", True, ["change_memory"]),
        (_CONTEXT, True, ["search_memory", "change_memory"]),
    ],
)
def test_memory_tool_visibility_and_order_in_answer_modes(
    context, can_write, choices, receipt_managed
):
    runner = _runner()
    memory = None if context is None else SimpleNamespace(context=context, can_write=can_write)
    observed = []

    def model(_messages, info):
        observed.append(info.instructions)
        definitions = [tool for tool in info.function_tools if tool.name.endswith("_memory")]
        assert [tool.name for tool in definitions] == choices
        assert all(tool.sequential for tool in definitions)
        return ModelResponse(parts=[TextPart("fixture answer")])

    with runner._agent.override(model=FunctionModel(model)):
        result = runner.run(
            prompt="普通问答", conversation=(), tools=_tools(memory, receipt_managed)
        )

    assert result.answer == "fixture answer"
    assert len(observed) == 1
    assert (_CONTEXT in observed[0]) == (context == _CONTEXT)


@pytest.mark.parametrize(
    ("receipt_managed", "returned", "phase"),
    [
        (False, {"saved": True, "key": "writing_order", "version": 10}, "finished"),
        (True, {"error": "version_required", "current_version": 10}, "failed"),
    ],
)
def test_memory_sdk_write_forwards_version_and_keeps_event_order(receipt_managed, returned, phase):
    runner = _runner()
    trace = []
    deltas = []
    change = Mock(side_effect=lambda **_: trace.append("write") or returned)
    memory = SimpleNamespace(context=_CONTEXT, can_write=True, change=change)

    async def model_stream(messages, info):
        assert _CONTEXT in info.instructions
        returns = [
            part for message in messages for part in message.parts
            if isinstance(part, ToolReturnPart)
        ]
        if not returns:
            yield {0: DeltaToolCall(
                name="change_memory", json_args=json.dumps(_CHANGE), tool_call_id="memory-write"
            )}
        else:
            (ret,) = returns
            assert (ret.tool_name, ret.tool_call_id, ret.content) == (
                "change_memory", "memory-write", returned
            )
            yield "fixture answer"

    with runner._agent.override(model=FunctionModel(stream_function=model_stream)):
        result = runner.run_stream(
            prompt="请记住写作偏好",
            conversation=(),
            tools=_tools(memory, receipt_managed),
            on_delta=deltas.append,
            on_tool_event=trace.append,
        )

    change.assert_called_once_with(**_CHANGE)
    assert trace == [
        AgentToolEvent(
            tool="change_memory",
            phase="started",
            call_id="memory-write",
            input={"action": "remember", "scope": "project", "key": "writing_order"},
        ),
        "write",
        AgentToolEvent(tool="change_memory", phase=phase, call_id="memory-write", output=returned),
    ]
    assert "".join(deltas) == result.answer == "fixture answer"


def test_planner_sees_memory_without_tools_but_direct_task_sees_neither():
    runner = _runner(direct_task=True)
    assert runner._task_agent is not None
    tools = _tools(SimpleNamespace(context=_CONTEXT, can_write=True), False)
    research_events = []

    def plan(_messages, info):
        assert _CONTEXT in info.instructions
        assert not info.function_tools
        return ModelResponse(parts=[ToolCallPart(
            info.output_tools[0].name,
            {"request_type": "conversation", "title": "fixture conversation"},
            tool_call_id="fixture-plan",
        )])

    def direct(_messages, info):
        assert _CONTEXT not in info.instructions
        assert not info.function_tools
        return ModelResponse(parts=[TextPart("fixture direct answer")])

    with runner._planner_agent.override(model=FunctionModel(plan)):
        assert runner.prepare_research(
            prompt="你好", conversation=(), tools=tools, on_event=research_events.append
        ) == "conversation"
    with runner._task_agent.override(model=FunctionModel(direct)):
        result = runner.run(prompt="按要求整理课堂材料", conversation=(), tools=tools)
    assert result.answer == "fixture direct answer"


def test_memory_sdk_does_not_reach_into_runner_or_private_adapter_helpers():
    assert sdk_memory_tools.__file__ is not None
    tree = ast.parse(Path(sdk_memory_tools.__file__).read_text(encoding="utf-8"))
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
