"""Keep material SDK registration, authorization visibility, and events stable."""

import ast
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner

_SEARCH = "search_research_materials"
_READ = "read_research_material_context"
_FAMILY = (_SEARCH, _READ)


def _runner():
    return PydanticAIKnowledgeRunner(
        base_url="https://model.invalid/v1",
        api_key="test-fixture",
        model="fixture",
        timeout_seconds=5,
    )


def _tools(enabled=True, **callbacks):
    return SimpleNamespace(
        release=SimpleNamespace(knowledge_release_id="fixture-release"),
        evidence={},
        research_material_tools_enabled=enabled,
        **callbacks,
    )


@pytest.mark.parametrize(
    ("enabled", "available", "visible"),
    [(False, _FAMILY, ()), (True, _FAMILY, _FAMILY), (True, (_READ,), (_READ,))],
)
def test_material_sdk_preserves_availability_order_and_schema(enabled, available, visible):
    tools = _tools(
        enabled=enabled,
        web_read_enabled=True,
        read_web_page=Mock(),
        research_analysis_tools_enabled=True,
        get_research_analysis=Mock(),
        **{name: Mock() for name in available},
    )
    runner = _runner()

    def model(_messages, info):
        names = [tool.name for tool in info.function_tools]
        index = names.index("read_web_page")
        assert names[index + 1 : index + 2 + len(visible)] == [*visible, "get_research_analysis"]
        schemas = {
            tool.name: tool.parameters_json_schema
            for tool in info.function_tools
            if tool.name in _FAMILY
        }
        assert list(schemas) == list(visible)
        if _SEARCH in schemas:
            assert schemas[_SEARCH]["required"] == ["query"]
            assert schemas[_SEARCH]["properties"]["limit"]["default"] == 5
        if _READ in schemas:
            assert schemas[_READ]["required"] == ["material_id"]
            properties = schemas[_READ]["properties"]
            assert {
                name: value["default"] for name, value in properties.items() if "default" in value
            } == {
                "parse_id": None,
                "segment_id": None,
                "before": 2,
                "after": 2,
            }
        return ModelResponse(parts=[TextPart("Fixture answer")])

    with runner._agent.override(model=FunctionModel(model)):
        assert runner.run(prompt="确认", conversation=(), tools=tools).answer == "Fixture answer"
    for name in available:
        getattr(tools, name).assert_not_called()


def test_material_sdk_resolves_current_event_dispatch_after_registration(monkeypatch):
    runner = _runner()
    original_emit = runner._emit_tool_event
    observed_emit = Mock(wraps=original_emit)
    monkeypatch.setattr(runner, "_emit_tool_event", observed_emit)
    query = Mock(return_value=[])
    tools = _tools(search_research_materials=query)
    calls = []

    async def model_stream(_messages, _info):
        calls.append(True)
        if len(calls) == 1:
            yield {
                0: DeltaToolCall(
                    name=_SEARCH,
                    json_args='{"query":"fixture","limit":51}',
                    tool_call_id="material-call",
                )
            }
        else:
            yield "Fixture answer"

    events = []
    with runner._agent.override(model=FunctionModel(stream_function=model_stream)):
        result = runner.run_stream(
            prompt="确认",
            conversation=(),
            tools=tools,
            on_delta=lambda _delta: None,
            on_tool_event=events.append,
        )

    query.assert_called_once_with("fixture", limit=50)
    assert result.answer == "Fixture answer"
    assert [(event.tool, event.phase, event.call_id) for event in events] == [
        (_SEARCH, "started", "material-call"),
        (_SEARCH, "finished", "material-call"),
    ]
    assert [call.args[0] for call in observed_emit.call_args_list] == events


def test_material_sdk_has_no_reverse_runner_or_private_adapter_import():
    from qunxue_api.adapters.research_agent import sdk_material_tools

    assert sdk_material_tools.__file__ is not None
    tree = ast.parse(Path(sdk_material_tools.__file__).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            source = node.module or ""
            assert not source.endswith("pydantic_runner")
            for alias in node.names:
                assert alias.name != "pydantic_runner"
                if node.level or source.startswith("qunxue_api."):
                    assert not alias.name.startswith("_")
        elif isinstance(node, ast.Import):
            assert all(not alias.name.endswith("pydantic_runner") for alias in node.names)
