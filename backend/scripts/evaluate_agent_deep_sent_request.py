"""Replay a frozen deep-request policy through the SDK without external access."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from evaluate_agent_prompt_policy import _deny_network, canonical
from openai import AsyncOpenAI
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider

from qunxue_api.adapters.research_agent import pydantic_runner as runtime
from qunxue_api.modules.agent_conversation import AgentEvidence

SUITE = Path(__file__).resolve().parents[1] / "evals" / "agent_deep_sent_request_v1.json"
SUITE_SHA256 = "89db8a0ba926b5bf98462f09077c50b1170a1854f1275f334b9322fbee199a1e"
HOST = "deep-policy-fixture.invalid"
CITATION = "fixture:catalogue:from-search"
ENTRY = "fixture-entry"
FAILED_ENTRY = "knowledge_entry_not_found"
SEARCH = "search_knowledge"
READ = "read_knowledge_entry"
REVIEW_START = "当前阶段：复核证据并形成结论。"
INVESTIGATE_START = "\n\n当前阶段：证据调查。"
CONTINUE_START = "上一段因输出长度限制中断。"


def _frozen_suite(path):
    suite = json.loads(path.read_text(encoding="utf-8"))
    if hashlib.sha256(canonical(suite)).hexdigest() != SUITE_SHA256:
        raise ValueError("fixture_pin_mismatch")
    cases = suite["cases"]
    if (
        len({case["group"] for case in cases}) != len(cases)
        or len({case["id"] for case in cases}) != len(cases)
        or {case["split"] for case in cases} != {"calibration", "test"}
    ):
        raise ValueError("fixture_split_overlap")
    return suite


class _Catalogue:
    """Only the two read operations under evaluation; no DB, write or network."""

    def __init__(self, query):
        self.query = query
        self.release = SimpleNamespace(knowledge_release_id="synthetic-release")
        self.evidence = {}
        self.selected_evidence_ids = ()
        self.dispatched = []
        self.deep_research_enabled = True
        self.web_search_enabled = False
        self.web_read_enabled = False

    def search_knowledge(self, query):
        self.dispatched.append(SEARCH)
        if query != self.query:
            raise AssertionError("unexpected_search_query")
        self.evidence[CITATION] = AgentEvidence(
            CITATION,
            "合成目录条目",
            "entry",
            "合成摘要",
            knowledge_id=ENTRY,
        )
        return [
            {
                "citation_id": CITATION,
                "knowledge_id": ENTRY,
                "title": "合成目录条目",
                "excerpt": "合成摘要",
            }
        ]

    def read_knowledge_entry(self, knowledge_id):
        self.dispatched.append(READ)
        if knowledge_id != ENTRY or CITATION not in self.evidence:
            raise AssertionError("entry_read_without_catalogue_handoff")
        return {"error": FAILED_ENTRY, "knowledge_id": ENTRY, "message": "该合成条目当前不可用。"}

    def select_evidence(self, ids):
        if any(key not in self.evidence for key in ids):
            raise AssertionError("selection_outside_catalogue")
        self.selected_evidence_ids = tuple(ids)
        return self.selected_evidence_ids


class _MissingPreviousPart(OpenAIChatModel):
    """Negative control at the SDK history serialization boundary, not app code."""

    def __init__(self, *args, partial, **kwargs):
        super().__init__(*args, **kwargs)
        self.partial = partial

    async def _map_messages(self, *args, **kwargs):
        mapped = await super()._map_messages(*args, **kwargs)
        if mapped[-1]["role"] == "user" and mapped[-1].get("content", "").startswith(
            CONTINUE_START
        ):
            return [
                row
                for row in mapped
                if not (row["role"] == "assistant" and row.get("content") == self.partial)
            ]
        return mapped


def _response(index, payload, fixture, *, text=None, tool=None, arguments=None, finish="stop"):
    identifier = {"id": f"fixture-{index}", "created": 1, "model": payload["model"]}
    usage = {
        "prompt_tokens": fixture["input_tokens"],
        "completion_tokens": fixture["output_tokens"],
        "total_tokens": fixture["input_tokens"] + fixture["output_tokens"],
    }
    if tool:
        call = {
            "id": f"fixture-tool-{index}",
            "type": "function",
            "function": {"name": tool, "arguments": canonical(arguments).decode()},
        }
        message = {"role": "assistant", "tool_calls": [call]}
        delta = {"role": "assistant", "tool_calls": [{"index": 0, **call}]}
        finish = "tool_calls"
    else:
        message = delta = {"role": "assistant", "content": text}
    if not payload.get("stream"):
        return httpx.Response(
            200,
            json={
                **identifier,
                "object": "chat.completion",
                "usage": usage,
                "choices": [{"index": 0, "message": message, "finish_reason": finish}],
            },
        )
    chunks = [
        {"choices": [{"index": 0, "delta": delta}]},
        {"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
        {"choices": [], "usage": usage},
    ]
    frames = [
        "data: " + json.dumps({**identifier, "object": "chat.completion.chunk", **chunk})
        for chunk in chunks
    ]
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        content="\n\n".join([*frames, "data: [DONE]", ""]),
    )


def _stage_and_fragment(user_message):
    if user_message.startswith(REVIEW_START):
        prefix, sep, _ = user_message.partition("\n\n")
        return "review", prefix + sep
    if user_message.startswith(CONTINUE_START):
        return "continue", user_message
    _, sep, suffix = user_message.rpartition(INVESTIGATE_START)
    return "investigate", sep + suffix


def _same_read_only_tools(payload, expected):
    return [definition["function"]["name"] for definition in payload["tools"]] == expected


def _evaluate(case, suite, control):
    fixture = suite["fixture"]
    tools = _Catalogue(case["query"])
    captures = []
    events = []
    visible = []
    truncate = case["scenario"] == "truncated_review"

    def respond(request):
        if request.url.host != HOST or request.url.path != "/v1/chat/completions":
            raise AssertionError("unexpected_fixture_request")
        if len(captures) >= case["maximums"]["requests"] + 2:
            raise AssertionError("fixture_request_hard_cap")
        payload = json.loads(request.content)
        messages = payload["messages"]
        user_message = next(row["content"] for row in reversed(messages) if row["role"] == "user")
        stage, fragment = _stage_and_fragment(user_message)
        tool_history = [row["content"] for row in messages if row["role"] == "tool"]
        previous = [row.get("content") for row in messages if row["role"] == "assistant"]
        earlier_continuation = any(item["stage"] == "continue" for item in captures)
        captures.append(
            {
                "stage": stage,
                "authored": hashlib.sha256(fragment.encode()).hexdigest()
                == suite["authored_stage_sha256"][stage],
                "known_scope": _same_read_only_tools(payload, suite["read_only_tools"]),
                "investigation_history": fixture["internal"] in previous
                and any(CITATION in row for row in tool_history),
                "failed_entry": any(FAILED_ENTRY in row for row in tool_history),
                "previous_part": fixture["partial"] in previous,
                "stream": payload.get("stream", False),
                "bytes": len(request.content),
            }
        )
        idx = len(captures)
        if stage == "investigate":
            if not tool_history:
                return _response(
                    idx, payload, fixture, tool=SEARCH, arguments={"query": case["query"]}
                )
            return _response(idx, payload, fixture, text=fixture["internal"])
        if stage == "review":
            if not truncate:
                return _response(idx, payload, fixture, text=fixture["short"])
            if not captures[-1]["failed_entry"]:
                return _response(
                    idx, payload, fixture, tool=READ, arguments={"knowledge_id": ENTRY}
                )
            return _response(idx, payload, fixture, text=fixture["partial"], finish="length")
        if control == "extra-read" and not earlier_continuation:
            return _response(idx, payload, fixture, tool=READ, arguments={"knowledge_id": ENTRY})
        return _response(idx, payload, fixture, text=fixture["tail"])

    url = f"https://{HOST}/v1"
    runner = runtime.PydanticAIKnowledgeRunner(
        base_url=url,
        api_key="local-only-fixture",
        model="fixture-model",
        timeout_seconds=5,
    )
    manifest = runner.initial_prompt_manifest()
    if manifest is None:
        return {"id": case["id"], "group": case["group"], "status": "blocked_authored_manifest"}

    connector = httpx.AsyncClient(transport=httpx.MockTransport(respond), trust_env=False)
    client = AsyncOpenAI(
        base_url=url, api_key="local-only-fixture", max_retries=0, http_client=connector
    )
    provider = OpenAIProvider(openai_client=client)
    model = (
        _MissingPreviousPart("fixture-model", provider=provider, partial=fixture["partial"])
        if control == "drop-history"
        else OpenAIChatModel("fixture-model", provider=provider)
    )
    override_fragment = nullcontext()
    if control == "sent-drift":
        review = runtime._DEEP_REVIEW_PREFIX.replace(
            "不得宣称失败的读取或未执行的步骤已完成", "请按需要概括读取状态"
        )
        override_fragment = patch.object(runtime, "_DEEP_REVIEW_PREFIX", review)
    question = case["question"]
    if control == "wire-padding":
        question += " " + "x" * 4096
    try:
        with override_fragment, runner._agent.override(model=model):
            marker_matches = runner.initial_prompt_manifest() == manifest
            result = runner.run_stream(
                prompt=question,
                conversation=(),
                tools=tools,
                on_delta=visible.append,
                on_tool_event=lambda event: events.append(
                    (
                        event.tool,
                        event.phase,
                        (event.output or {}).get("found"),
                    )
                ),
            )
    except Exception:
        # Do not expose exception class attributes or synthetic fixture content.
        return {"id": case["id"], "group": case["group"], "status": "runner_failed"}
    finally:
        asyncio.run(connector.aclose())

    stages = [item["stage"] for item in captures]
    expected = ["investigate", "investigate", "review"]
    expected_events = [(SEARCH, "started", None), (SEARCH, "finished", None)]
    if truncate:
        expected.extend(("review", "continue"))
        expected_events.extend(((READ, "started", None), (READ, "finished", False)))
    final = fixture["partial"] + fixture["tail"] if truncate else fixture["short"]
    rules = {
        "stage_order": stages == expected,
        "recorded_manifest_matches": marker_matches,
        "authored_stage_requests": all(item["authored"] for item in captures),
        "closed_tool_surface": all(item["known_scope"] for item in captures),
        "investigation_handoff": all(
            item["investigation_history"] for item in captures if item["stage"] != "investigate"
        ),
        "precise_read_dispatch": tools.dispatched == ([SEARCH, READ] if truncate else [SEARCH]),
        "read_events": events == expected_events,
        "continuation_keeps_failure_and_partial": all(
            item["failed_entry"] and item["previous_part"]
            for item in captures
            if item["stage"] == "continue"
        ),
        "reviewed_stream_only": "".join(visible) == result.answer == final
        and all(item["stream"] == (item["stage"] != "investigate") for item in captures),
        "closed_citations": tuple(item.citation_id for item in result.citations) == (CITATION,),
    }
    metrics = {
        "requests": len(captures),
        "read_dispatches": len(tools.dispatched),
        "request_bytes": sum(item["bytes"] for item in captures),
        "fixture_tokens": result.input_tokens + result.output_tokens,
    }
    return {
        "id": case["id"],
        "group": case["group"],
        "status": "evaluated",
        "observed_manifest": manifest.sha256,
        "metrics": metrics,
        "rule_total": len(rules),
        "failed_rules": sorted(name for name, passed in rules.items() if not passed),
        "failed_budgets": sorted(
            name for name, cap in case["maximums"].items() if metrics[name] > cap
        ),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", type=Path, default=SUITE)
    parser.add_argument("--split", choices=("calibration", "test"), default="test")
    parser.add_argument(
        "--control", choices=("sent-drift", "drop-history", "extra-read", "wire-padding")
    )
    args = parser.parse_args(argv)
    try:
        suite = _frozen_suite(args.suite)
    except (ValueError, OSError, KeyError, TypeError):
        parser.exit(2, "Deep sent-request fixture unavailable or altered.\n")
    sys.addaudithook(_deny_network)
    results = [
        _evaluate(case, suite, args.control)
        for case in suite["cases"]
        if case["split"] == args.split
    ]
    passed = bool(results) and all(
        result["status"] == "evaluated"
        and not result["failed_rules"]
        and not result["failed_budgets"]
        for result in results
    )
    print(
        canonical(
            {
                "suite": suite["id"],
                "suite_sha256": SUITE_SHA256,
                "reference_commit": suite["reference_commit"],
                "reference_manifest": suite["reference_manifest"],
                "split": args.split,
                "mode": "synthetic_openai_sdk_transport",
                "passed": passed,
                "cases": results,
            }
        ).decode()
    )
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
