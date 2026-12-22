"""Public catalogue SDK schemas, traces, and boundaries on the composed runner."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart, ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

from qunxue_api.adapters.research_agent import sdk_catalogue_tools
from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.modules.agent_conversation import AgentEvidence

_SEARCH = "search_knowledge"
_ENTRY = "read_knowledge_entry"
_SOURCES = "read_sources"
_BROWSE = "browse_knowledge_directory"
_READS = (_ENTRY, _SOURCES, _BROWSE)
_PAYLOADS = {
    _SEARCH: {"query": "邻里互助"},
    _ENTRY: {"knowledge_id": "fixture-entry"},
    _SOURCES: {"source_ids": ["fixture-source"]},
    _BROWSE: {},
}


def _runner():
    return PydanticAIKnowledgeRunner(
        base_url="https://model.invalid/v1",
        api_key="test-fixture",
        model="fixture",
        timeout_seconds=5,
    )


def _tools(**callbacks):
    return SimpleNamespace(
        release=SimpleNamespace(knowledge_release_id="fixture-release"),
        evidence={},
        **callbacks,
    )


def _stream(runner, tools, calls, events, returns):
    async def model_stream(messages, _info):
        received = [
            part for message in messages for part in message.parts
            if isinstance(part, ToolReturnPart)
        ]
        i = len(received)
        if i == len(calls):
            assert [(part.tool_name, part.tool_call_id) for part in received] == [
                (name, f"catalogue-call-{idx}") for idx, (name, _) in enumerate(calls)
            ]
            returns.extend(part.content for part in received)
            yield "Fixture answer"
            return
        name, payload = calls[i]
        yield {0: DeltaToolCall(
            name=name, json_args=json.dumps(payload), tool_call_id=f"catalogue-call-{i}"
        )}

    chunks = []
    with runner._agent.override(model=FunctionModel(stream_function=model_stream)):
        result = runner.run_stream(
            prompt="请检索知识库、浏览目录、阅读条目和给出来源。",
            conversation=(), tools=tools, on_delta=chunks.append, on_tool_event=events.append,
        )
    assert result.answer == "".join(chunks) == "Fixture answer"
    return result


@pytest.mark.parametrize("receipt_managed", [False, True])
def test_catalogue_schemas_and_registration_slots_are_preserved(receipt_managed):
    tools = _tools(
        theory_plan_requires_human_receipt=receipt_managed,
        web_search_enabled=True,
        research_analysis_tools_enabled=True,
        research_handoff_tools_enabled=True,
        search_web=Mock(),
        propose_case_comparison=Mock(),
        propose_start_research=Mock(),
    )
    runner = _runner()

    def model(_messages, info):
        definitions = {item.name: item for item in info.function_tools}
        names = list(definitions)
        front = names.index("search_frontier")
        analysis = names.index("propose_case_comparison")
        assert names[front:front + 3] == ["search_frontier", _SEARCH, "search_web"]
        assert names[analysis + 1:analysis + 5] == [*_READS, "propose_start_research"]
        for name, example in _PAYLOADS.items():
            definition = definitions[name]
            assert definition.parameters_json_schema.get("required", []) == list(example)
            assert not definition.sequential
        properties = definitions[_BROWSE].parameters_json_schema["properties"]
        assert properties["limit"]["default"] == 24
        assert properties["query"]["default"] is None
        return ModelResponse(parts=[TextPart("Fixture answer")])

    with runner._agent.override(model=FunctionModel(model)):
        assert runner.run(prompt="目录查询", conversation=(), tools=tools).answer
    tools.search_web.assert_not_called()
    tools.propose_case_comparison.assert_not_called()
    tools.propose_start_research.assert_not_called()


def test_catalogue_returns_full_model_results_but_keeps_traces_bounded():
    text = "学" * 300
    source = {"source_id": "fixture-source", "title": "Fixture source", "year": 2020}
    entry = {
        "knowledge_id": "fixture-entry", "title": "Fixture entry",
        "content": text, "source_ids": [source["source_id"]],
    }
    previews = [
        {"knowledge_id": f"fixture-preview-{i}", "title": f"Preview {i}"}
        for i in range(5)
    ]
    directory = [{"node_id": "fixture-node", "title": "Fixture node", "entries": previews}]
    search = [
        {
            "knowledge_id": f"fixture-result-{i}", "citation_id": f"retrieval:fixture-{i}",
            "title": f"Search result {i}", "excerpt": text, "evidence_status": "verified",
        }
        for i in range(5)
    ]
    search[0]["source_citation_ids"] = ["source:fixture-source"]
    tools = _tools(
        search_knowledge=Mock(return_value=search),
        read_knowledge_entry=Mock(return_value=entry),
        read_sources=Mock(return_value=[source]),
        browse_knowledge_directory=Mock(return_value=directory),
    )
    citation_ids = [search[0]["citation_id"], "source:fixture-source"] + [
        item["citation_id"] for item in search[1:]
    ]
    for item in citation_ids:
        tools.evidence[item] = AgentEvidence(
            citation_id=item, label=f"Fixture {item}", kind="entry", excerpt="Fixture excerpt"
        )
    browse_input = {"query": "邻里互助", "limit": 999}
    calls = [(_SEARCH, _PAYLOADS[_SEARCH]), (_BROWSE, browse_input)] + [
        (name, _PAYLOADS[name]) for name in (_ENTRY, _SOURCES)
    ]
    events, returns = [], []
    result = _stream(_runner(), tools, calls, events, returns)

    assert returns == [search, directory, entry, [source]]
    assert result.release_id == "fixture-release"
    assert [item.citation_id for item in result.citations] == citation_ids
    assert [(event.tool, event.call_id, event.phase) for event in events] == [
        (name, f"catalogue-call-{idx}", phase)
        for idx, (name, _) in enumerate(calls) for phase in ("started", "finished")
    ]
    tools.search_knowledge.assert_called_once_with("邻里互助")
    tools.browse_knowledge_directory.assert_called_once_with(query="邻里互助", limit=40)
    tools.read_knowledge_entry.assert_called_once_with("fixture-entry")
    tools.read_sources.assert_called_once_with(["fixture-source"])
    browse_trace_input = {**browse_input, "limit": 40}
    assert events[2].input == events[3].input == browse_trace_input
    search_trace, directory_trace, entry_trace, source_trace = events[1::2]
    assert search_trace.output["result_count"] == 5
    assert len(search_trace.output["items"]) == 4
    assert search_trace.output["items"][0]["excerpt"] == text[:219] + "…"
    assert "source_citation_ids" not in search_trace.output["items"][0]
    assert directory_trace.output["items"][0]["entries"] == previews[:3]
    assert "Fixture node（Preview 0、Preview 1、Preview 2）" in directory_trace.detail
    assert entry_trace.output == {
        "found": True, "knowledge_id": "fixture-entry", "title": "Fixture entry",
        "excerpt": text[:219] + "…",
    }
    assert source_trace.output == {
        "result_count": 1, "items": [{"source_id": "fixture-source", "title": "Fixture source"}],
    }


@pytest.mark.parametrize(("tool", "error"), [
    (_SEARCH, "knowledge_search_failed"),
    (_ENTRY, "knowledge_entry_read_failed"),
    (_SOURCES, "source_read_failed"),
    (_BROWSE, "knowledge_directory_browse_failed"),
])
def test_catalogue_operational_failures_preserve_the_distinct_contracts(tool, error):
    exception = RuntimeError("synthetic internal details")
    callback = Mock(side_effect=exception)
    tools = _tools(**{tool: callback})
    runner = _runner()
    calls, events, returns = [(tool, _PAYLOADS[tool])], [], []
    if tool == _SEARCH:
        result = _stream(runner, tools, calls, events, returns)
        assert returns[0]["error"] == error
        assert returns[0]["retryable"] is True
        assert not result.citations
    else:
        with pytest.raises(RuntimeError, match="synthetic internal details") as raised:
            _stream(runner, tools, calls, events, returns)
        assert raised.value is exception
        assert not returns
    callback.assert_called_once()
    assert [(item.tool, item.phase, item.call_id) for item in events] == [
        (tool, "started", "catalogue-call-0"), (tool, "failed", "catalogue-call-0"),
    ]
    assert events[-1].error == error
    assert "synthetic internal details" not in repr((events, returns))


def test_catalogue_sdk_has_no_reverse_runner_or_private_adapter_import():
    assert sdk_catalogue_tools.__file__ is not None
    tree = ast.parse(Path(sdk_catalogue_tools.__file__).read_text(encoding="utf-8"))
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
