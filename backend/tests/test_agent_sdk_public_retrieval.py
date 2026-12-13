"""Exercise the composed SDK's public discovery, web gates, traces and evidence."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart, ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from pydantic_ai.toolsets import FunctionToolset

from qunxue_api.adapters.research_agent import sdk_frontier_web_tools
from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.modules.agent_conversation import AgentEvidence, AgentInterrupted

_FRONTIER = "search_frontier"
_SEARCH = "search_web"
_READ = "read_web_page"
_URL = "https://article.example.invalid/research"


def _runner():
    return PydanticAIKnowledgeRunner(
        base_url="https://model.invalid/v1",
        api_key="test-fixture",
        model="fixture",
        timeout_seconds=5,
    )


def _registry(web, frontier=None):
    catalog = Mock()
    catalog.current_release.return_value = SimpleNamespace(
        knowledge_release_id="fixture-release",
        content_hash="fixture-content",
    )
    tools = KnowledgeToolRegistry(catalog, web_research=web, frontier=frontier)
    tools.enable_web_search()
    return tools


def _stream(runner, tools, calls, events, *, cancel_before_dispatch=False):
    returns, chunks = [], []
    armed = False

    async def model_stream(messages, _info):
        nonlocal armed
        received = [
            part
            for message in messages
            for part in message.parts
            if isinstance(part, ToolReturnPart)
        ]
        index = len(received)
        if index == len(calls):
            assert [(p.tool_name, p.tool_call_id) for p in received] == [
                (name, f"public-{i}") for i, (name, _) in enumerate(calls)
            ]
            returns.extend(p.content for p in received)
            yield "Fixture answer"
            return
        name, payload = calls[index]
        armed = True
        yield {
            0: DeltaToolCall(
                name=name, json_args=json.dumps(payload), tool_call_id=f"public-{index}"
            )
        }

    with runner._agent.override(model=FunctionModel(stream_function=model_stream)):
        result = runner.run_stream(
            prompt="查找研究线索",
            conversation=(),
            tools=tools,
            on_delta=chunks.append,
            on_tool_event=events.append,
            is_cancelled=(lambda: armed) if cancel_before_dispatch else None,
            # Exercise the pre-dispatch gate, not the periodic cancellation poll.
            can_cancel=lambda: False,
        )
    assert result.answer == "".join(chunks) == "Fixture answer"
    return result, returns


@pytest.mark.parametrize(
    ("search", "read", "missing", "visible"),
    [
        (False, False, None, []),
        (True, False, None, [_SEARCH]),
        (False, True, None, [_READ]),
        (True, True, None, [_SEARCH, _READ]),
        (True, None, None, [_SEARCH, _READ]),
        (True, True, _READ, [_SEARCH]),
        (True, True, _SEARCH, [_READ]),
    ],
)
def test_frontier_is_local_and_web_tools_use_independent_per_turn_gates(
    search,
    read,
    missing,
    visible,
):
    runner = _runner()
    tools = Mock(
        spec=["release", "evidence", "web_search_enabled", _SEARCH, _READ],
        release=SimpleNamespace(knowledge_release_id="fixture-release"),
        evidence={},
        web_search_enabled=search,
        search_web=Mock(),
        read_web_page=Mock(),
    )
    if read is not None:
        tools.web_read_enabled = read
    if missing:
        setattr(tools, missing, None)

    def model(_messages, info):
        definitions = {tool.name: tool for tool in info.function_tools}
        assert [
            name for name in definitions if name in {_FRONTIER, "search_knowledge", _SEARCH, _READ}
        ] == [_FRONTIER, "search_knowledge", *visible]
        for name in [_FRONTIER, *visible]:
            schema = definitions[name].parameters_json_schema
            assert schema["required"] == (["url"] if name == _READ else ["query"])
            if name == _FRONTIER:
                assert schema["properties"]["since_days"]["default"] is None
            if name == _SEARCH:
                assert schema["properties"]["limit"]["default"] == 5
        return ModelResponse(parts=[TextPart("Fixture answer")])

    with runner._agent.override(model=FunctionModel(model)):
        assert runner.run(prompt="查找线索", conversation=(), tools=tools).answer


def test_only_read_page_is_added_to_previous_evidence_and_search_is_bounded():
    web, frontier = Mock(), Mock()
    frontier.search_frontier.return_value = {"leads": [{"title": "Lead"}], "evidence": []}
    web.search.return_value = [
        {"title": f"Preview {i}", "snippet": "摘" * 300, "url": f"{_URL}/{i}"} for i in range(5)
    ]
    web.read.return_value = {"title": "Article", "content": "正文"}
    tools = _registry(web, frontier)
    tools.evidence["prior"] = AgentEvidence(
        citation_id="prior",
        label="Old source",
        kind="entry",
        excerpt="Old excerpt",
    )
    tools.select_evidence(("prior",))
    calls = [
        (_FRONTIER, {"query": "线索", "since_days": 30}),
        (_SEARCH, {"query": "研究", "limit": 99}),
        (_SEARCH, {"query": " 研究 ", "limit": -1}),
        (_READ, {"url": f"{_URL}/2"}),
    ]
    events = []
    result, returns = _stream(_runner(), tools, calls, events)
    frontier.search_frontier.assert_called_once_with("线索", 30, None)
    web.search.assert_called_once_with("研究", limit=50)
    web.read.assert_called_once_with(f"{_URL}/2")
    assert returns[0] == frontier.search_frontier.return_value
    assert len(returns[1]) == 5 and returns[1][0]["excerpt"] == "摘" * 300
    assert returns[2]["error"] == events[3].error == "duplicate_web_query"
    assert returns[3]["content"] == "正文"
    assert [item.citation_id for item in result.citations] == ["prior", f"web:{_URL}/2"]
    assert result.citations[-1].excerpt == "正文"
    assert [(event.tool, event.call_id, event.phase) for event in events] == [
        (name, f"public-{i}", phase)
        for i, (name, _) in enumerate(calls[1:], start=1)
        for phase in ("started", "failed" if i == 2 else "finished")
    ]
    assert events[0].input["limit"] == 50 and events[2].input["limit"] == 1
    assert events[1].output["result_count"] == 5
    assert len(events[1].output["items"]) == 4
    assert events[1].output["items"][0]["excerpt"] == "摘" * 219 + "…"


@pytest.mark.parametrize(
    ("name", "payload", "error"),
    [
        (_SEARCH, {"query": "研究"}, "web_search_failed"),
        (_READ, {"url": _URL}, "web_page_read_failed"),
    ],
)
def test_cancel_before_dispatch_then_reuse_runner_without_leaking_errors(name, payload, error):
    web, runner, events = Mock(), _runner(), []
    web.search.side_effect = web.read.side_effect = RuntimeError("internal fixture detail")
    tools = _registry(web)
    calls = [(name, payload)]
    with pytest.raises(AgentInterrupted, match="before another tool"):
        _stream(runner, tools, calls, events, cancel_before_dispatch=True)
    assert not events and not web.method_calls and not tools.selected_evidence_ids

    result, returns = _stream(runner, tools, calls, events)
    assert len(web.method_calls) == 1 and not result.citations
    assert [e.phase for e in events] == ["started", "failed"]
    assert events[-1].error == returns[0]["error"] == error
    assert returns[0]["retryable"] is False
    assert "internal fixture detail" not in repr((events, returns))


def test_public_retrieval_sdk_owns_all_three_bindings_without_reverse_imports():
    (toolset,) = _runner()._agent.toolsets
    assert isinstance(toolset, FunctionToolset)
    for name in (_FRONTIER, _SEARCH, _READ):
        tool = toolset.tools[name]
        assert tool.function.__module__ == sdk_frontier_web_tools.__name__
        if name != _FRONTIER:
            assert tool.prepare is not None
            assert tool.prepare.__module__ == sdk_frontier_web_tools.__name__

    assert sdk_frontier_web_tools.__file__ is not None
    tree = ast.parse(Path(sdk_frontier_web_tools.__file__).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            source = node.module or ""
            names = [alias.name for alias in node.names]
            assert not source.endswith("pydantic_runner") and "pydantic_runner" not in names
            if node.level or source.startswith("qunxue_api."):
                assert all(not name.startswith("_") for name in names)
        elif isinstance(node, ast.Import):
            assert all(not alias.name.endswith("pydantic_runner") for alias in node.names)
