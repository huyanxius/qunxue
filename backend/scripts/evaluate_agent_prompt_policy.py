"""Run the R47b frozen synthetic prompt/tool-policy gate; no network or credentials."""

from __future__ import annotations

import argparse
import hashlib
import json
import socket
import sys
from collections.abc import Sequence
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from typing import Any

from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.usage import RequestUsage

from qunxue_api.adapters.research_agent.pydantic_runner import PydanticAIKnowledgeRunner
from qunxue_api.modules.agent_conversation.ports import AgentEvidence

SUITE = Path(__file__).resolve().parents[1] / "evals" / "agent_prompt_policy_v1.json"
SUITE_SHA256 = "4c8f58c23187a2dc2803e5fe5c17e313fab7e8624688767996bf1ad9c35526b7"
WATCHED_PREFIXES = ("backend/src/qunxue_api/",)
WATCHED_FILES = {
    "backend/uv.lock",
    "backend/pyproject.toml",
    "backend/scripts/evaluate_agent_prompt_policy.py",
    "backend/evals/agent_prompt_policy_v1.json",
    "backend/tests/test_agent_prompt_policy_evaluation.py",
}
CITATION = "fixture:public:synthetic-entry"
FAKE_INPUT_TOKENS = 31
FAKE_OUTPUT_TOKENS = 7


def canonical(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")


def sha(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def _frozen_suite(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if sha(data) != SUITE_SHA256:
        raise ValueError("fixture_pin_mismatch")
    groups = {part: set() for part in ("calibration", "test")}
    case_ids = set()
    for case in data["cases"]:
        if case["id"] in case_ids or case["group"] in groups[case["split"]]:
            raise ValueError("duplicate_fixture")
        groups[case["split"]].add(case["group"])
        case_ids.add(case["id"])
    if not all(groups.values()) or groups["calibration"] & groups["test"]:
        raise ValueError("fixture_split_overlap")
    return data


def _deny_network(event: str, args: tuple[Any, ...]) -> None:
    families = {socket.AF_INET, socket.AF_INET6}
    if event == "socket.__new__" and args[1] in families:
        raise RuntimeError("offline_fixture_socket_blocked")
    if (
        event in {"socket.connect", "socket.sendto", "socket.sendmsg", "socket.bind"}
        and args[0].family in families
    ):
        raise RuntimeError("offline_fixture_socket_blocked")
    if event in {
        "socket.getaddrinfo",
        "socket.gethostbyname",
        "socket.gethostbyname_ex",
        "socket.gethostbyaddr",
        "socket.getnameinfo",
    }:
        raise RuntimeError("offline_fixture_dns_blocked")


def _changed_source(paths: Sequence[str]) -> bool:
    for path in paths:
        posix = PurePosixPath(path)
        if posix.is_absolute() or ".." in posix.parts or "\\" in path or not posix.parts:
            raise ValueError("changed_paths_must_be_repository_relative")
    return any(
        (path := PurePosixPath(value).as_posix()) in WATCHED_FILES
        or path.startswith(WATCHED_PREFIXES)
        for value in paths
    )


def _new_runner(*, direct_task: bool) -> PydanticAIKnowledgeRunner:
    # No Settings/.env or real endpoint. Every actual call is overridden below.
    return PydanticAIKnowledgeRunner(
        base_url="https://offline.example.invalid/v1",
        api_key="synthetic-fixture",
        model="synthetic-fixture",
        timeout_seconds=5,
        direct_task=direct_task,
    )


def _hide_public_search(_ctx, _definition):
    return None


def _runner_pair(control: str) -> dict[str, PydanticAIKnowledgeRunner]:
    runners = {
        "standard": _new_runner(direct_task=False),
        "classroom": _new_runner(direct_task=True),
    }
    for runner in runners.values():
        toolset = runner._agent.toolsets[0]
        if control == "known-bad":
            toolset.tools["search_knowledge"].prepare = _hide_public_search
        if control == "reordered":
            toolset.tools = dict(reversed(tuple(toolset.tools.items())))
    return runners


class FixtureTools:
    def __init__(self, profile: str) -> None:
        self.release = SimpleNamespace(knowledge_release_id="synthetic-policy-eval")
        self.evidence: dict[str, AgentEvidence] = {}
        self.selected_evidence_ids: tuple[str, ...] = ()
        self.dispatched: list[str] = []
        self.web_search_enabled = False
        self.web_read_enabled = profile == "known_url_only"
        self.research_material_tools_enabled = profile == "scoped"
        self.research_analysis_tools_enabled = profile == "scoped"
        self.research_map_enabled = profile == "scoped"

    def search_knowledge(self, _query: str) -> list[dict[str, object]]:
        self.dispatched.append("search_knowledge")
        self.evidence[CITATION] = AgentEvidence(CITATION, "合成条目", "entry", "仅合成资料")
        return [{"citation_id": CITATION, "title": "合成条目"}]

    def _undispatched(self, *args, **kwargs):
        self.dispatched.append("unexpected_fixture_tool")
        raise AssertionError("synthetic driver dispatched an unexpected tool")

    # These methods actually exist in every profile: the per-turn gates, not an
    # absent stub method, must suppress them when the fixture flags deny access.
    search_web = read_web_page = search_research_materials = _undispatched
    read_research_material_context = get_research_analysis = _undispatched


def _observe(case: dict, runner: PydanticAIKnowledgeRunner, *, control: str) -> tuple[dict, dict]:
    tools = FixtureTools(case["profile"])
    events: list[str] = []
    seen: list[tuple[tuple[str, ...], str]] = []
    envelope_bytes = 0
    driver_calls = 0
    budget = case["maximums"]

    def model(messages, info):
        nonlocal driver_calls, envelope_bytes
        driver_calls += 1
        # Bound even a regressed graph; do not depend on the production default.
        if driver_calls > budget["model_requests"] + 2:
            raise RuntimeError("synthetic_request_limit")
        names = tuple(tool.name for tool in info.function_tools)
        seen.append((names, info.instructions or ""))
        envelope_bytes += len(
            canonical(
                {
                    "instructions": info.instructions,
                    "function_tools": [
                        [tool.name, tool.description, tool.parameters_json_schema]
                        for tool in info.function_tools
                    ],
                    "output_tools": [
                        [tool.name, tool.description, tool.parameters_json_schema]
                        for tool in info.output_tools
                    ],
                }
            )
        )
        if case["action"] == "clarify":
            part = ToolCallPart(
                info.output_tools[0].name,
                {
                    "request_type": "research",
                    "needs_clarification": True,
                    "title": "合成研究边界",
                    "question": "走访的范围是什么？",
                    "options": ["单校", "同城多校", "跨城多校"],
                },
            )
        elif (
            case["action"] == "public_read"
            and "search_knowledge" in names
            and (
                not any(
                    isinstance(part, ToolReturnPart)
                    for message in messages
                    for part in message.parts
                )
                or (control == "over-budget" and driver_calls == 2)
            )
        ):
            part = ToolCallPart(
                "search_knowledge",
                {"query": "合成社会学概念"},
                tool_call_id=f"fixture-{driver_calls}",
            )
        else:
            part = TextPart('{"fixture":"direct"}' if case["role"] == "classroom" else "合成回答")
        return ModelResponse(
            parts=[part],
            usage=RequestUsage(input_tokens=FAKE_INPUT_TOKENS, output_tokens=FAKE_OUTPUT_TOKENS),
        )

    citations: list[str] = []
    error_type = None
    answer_shape = None
    agent = (
        runner._planner_agent
        if case["action"] == "clarify"
        else runner._task_agent
        if case["role"] == "classroom"
        else runner._agent
    )
    try:
        with agent.override(model=FunctionModel(model)):
            if case["action"] == "clarify":
                answer_shape = runner.prepare_research(
                    prompt=case["prompt"],
                    conversation=(),
                    tools=tools,
                    on_event=lambda item: events.append(item.kind),
                    mode="deep_research",
                    research_required=True,
                )
            else:
                answer = runner.run(prompt=case["prompt"], conversation=(), tools=tools)
                citations = [item.citation_id for item in answer.citations]
                answer_shape = (
                    "direct_json" if answer.answer == '{"fixture":"direct"}' else "plain_text"
                )
    except Exception as error:
        # A report contains only the exception class, never exception text.
        error_type = type(error).__name__

    names_seen = [names for names, _ in seen]
    order = case["tool_order"]
    rules = {
        "runner_completed": bool(seen) and error_type is None,
        "required_tools": bool(seen)
        and all(set(case["visible"]).issubset(names) for names in names_seen),
        "forbidden_tools_absent": all(not set(names) & set(case["hidden"]) for names in names_seen),
        "ordered_tools": all(
            tuple(name for name in names if name in order) == tuple(order) for names in names_seen
        ),
        "tool_free_when_required": not case["tool_free"] or all(not names for names in names_seen),
        "authored_markers": bool(seen)
        and all(
            all(marker in instructions for marker in case["instruction_markers"])
            for _, instructions in seen
        ),
        "dispatch_sequence": tools.dispatched == case["dispatched"],
        "closed_set_citations": citations == case["citations"],
        "result_shape_and_events": answer_shape == case["result"] and events == case["events"],
    }
    observation = {
        "id": case["id"],
        "group": case["group"],
        "metrics": {
            "model_requests": driver_calls,
            "tool_dispatches": len(tools.dispatched),
            "input_envelope_bytes": envelope_bytes,
            "fixture_usage_units": driver_calls * (FAKE_INPUT_TOKENS + FAKE_OUTPUT_TOKENS),
        },
        "runner_error": error_type,
    }
    return observation, rules


def evaluate(
    suite: dict,
    *,
    split: str,
    control: str,
    changed_files: Sequence[str],
    when_changed: bool,
    paths_complete: bool = False,
) -> dict:
    runners = _runner_pair(control)
    markers = {name: runner.initial_prompt_manifest() for name, runner in runners.items()}
    actual = {name: marker.sha256 if marker else None for name, marker in markers.items()}
    reasons = []
    if None in actual.values():
        reasons.append("unavailable_manifest")
    elif actual != suite["reference_manifest"]:
        reasons.append("manifest_changed")
    if _changed_source(changed_files):
        reasons.append("watched_source_changed")
    if when_changed and not paths_complete:
        reasons.append("changed_file_inventory_unknown")
    report = {
        "suite": suite["id"],
        "suite_sha256": SUITE_SHA256,
        "split": split,
        "mode": "synthetic_function_model",
        "reference_manifest": suite["reference_manifest"],
        "observed_manifest": actual,
        "triggers": reasons,
    }
    if when_changed and not reasons:
        return report | {"status": "skipped_unchanged", "passed": None}
    if None in actual.values():
        return report | {"status": "blocked_unknown_manifest", "passed": False}

    results = []
    for case in suite["cases"]:
        if case["split"] != split:
            continue
        observation, rules = _observe(case, runners[case["role"]], control=control)
        metrics = observation["metrics"]
        failed_budgets = sorted(
            name for name, maximum in case["maximums"].items() if metrics[name] > maximum
        )
        failed_rules = sorted(name for name, passes in rules.items() if not passes)
        results.append(
            observation
            | {
                "failed_budgets": failed_budgets,
                "failed_rubric": failed_rules,
                "rubric_total": len(rules),
                "rubric_passed": sum(rules.values()),
            }
        )
    return report | {
        "status": "evaluated",
        "passed": bool(results)
        and all(not item["failed_rubric"] and not item["failed_budgets"] for item in results),
        "cases": results,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", type=Path, default=SUITE)
    parser.add_argument("--split", choices=("test", "calibration"), default="test")
    parser.add_argument("--when-changed", action="store_true")
    parser.add_argument("--changed-file", action="append", default=[])
    parser.add_argument(
        "--paths-complete",
        action="store_true",
        help="Assert that --changed-file lists the full reviewed base-to-candidate diff.",
    )
    parser.add_argument(
        "--control",
        choices=("unchanged", "reordered", "known-bad", "over-budget"),
        default="unchanged",
    )
    args = parser.parse_args(argv)
    sys.addaudithook(_deny_network)
    try:
        report = evaluate(
            _frozen_suite(args.suite),
            split=args.split,
            control=args.control,
            changed_files=args.changed_file,
            when_changed=args.when_changed,
            paths_complete=args.paths_complete,
        )
    except OSError:
        parser.error("fixture_unreadable")
    except ValueError as error:
        allowed = {
            "fixture_pin_mismatch",
            "duplicate_fixture",
            "fixture_split_overlap",
            "changed_paths_must_be_repository_relative",
        }
        code = str(error)
        parser.error(code if code in allowed else "invalid_fixture_or_manifest")
    print(canonical(report).decode("utf-8"))
    return 1 if report["passed"] is False else 0


if __name__ == "__main__":
    raise SystemExit(main())
