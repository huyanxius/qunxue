"""Keep the SDK request regression gate offline and part of delivery."""

import json
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
SCRIPT = BACKEND / "scripts" / "evaluate_agent_deep_sent_request.py"
FIXTURE = BACKEND / "evals" / "agent_deep_sent_request_v1.json"
MAP_TRANSITION = BACKEND / "evals" / "agent_prompt_policy_v1_recipe_v3_transition.json"
CONTEXT_TRANSITION = BACKEND / "evals" / "agent_prompt_policy_v1_recipe_v4_transition.json"

# One isolated process avoids repeatedly importing the model SDK in serial CI.
_REPLAY = """
import contextlib
import io
import json
import os
from pathlib import Path
from unittest.mock import patch
import sys
sys.path.insert(0, 'tests')
from agent_prompt_recipe_history import before_context
import evaluate_agent_deep_sent_request as gate

def cli(*args):
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            code = gate.main(args)
        except SystemExit as exit:
            code = exit.code
    return {'code': code, 'stdout': stdout.getvalue(), 'stderr': stderr.getvalue()}

results = {split: cli('--split', split) for split in ('calibration', 'test')}
for control in ('sent-drift', 'drop-history', 'extra-read', 'wire-padding'):
    results[control] = cli('--split', 'test', '--control', control)

original = gate.runtime.PydanticAIKnowledgeRunner

def map_recipe(**kwargs):
    runner = original(**kwargs)
    runner._prompt_recipes = before_context(runner)
    return runner

with patch.object(gate.runtime, 'PydanticAIKnowledgeRunner', map_recipe):
    for split in ('calibration', 'test'):
        results['map-' + split] = cli('--split', split)

def previous_recipe(**kwargs):
    runner = map_recipe(**kwargs)
    role, agent, literal, slots, output = runner._prompt_recipes[0]
    assert role == 'answer'
    map_slots = ('research_map.user_prefix', 'research_map.user_suffix')
    assert tuple(label for label, _ in slots if label in map_slots) == map_slots
    old = tuple(item for item in slots if item[0] not in map_slots)
    runner._prompt_recipes[0] = role, agent, literal, old, output
    return runner

with patch.object(gate.runtime, 'PydanticAIKnowledgeRunner', previous_recipe):
    for split in ('calibration', 'test'):
        results['previous-' + split] = cli('--split', split)

def changed_planner(**kwargs):
    runner = original(**kwargs)
    role, agent, literal, slots, output = runner._prompt_recipes[1]
    assert role == 'planning'
    text = 'The synthetic planning step starts with a schedule.'
    runner._planner_agent.instructions(lambda: text)
    runner._prompt_recipes[1] = role, agent, literal, (*slots, ('synthetic_planning', text)), output
    return runner

with patch.object(gate.runtime, 'PydanticAIKnowledgeRunner', changed_planner):
    results['other-recipe'] = cli('--split', 'test')

def no_manifest(**kwargs):
    runner = original(**kwargs)
    runner.initial_prompt_manifest = lambda: None
    return runner

with patch.object(gate.runtime, 'PydanticAIKnowledgeRunner', no_manifest):
    results['unknown-recipe'] = cli('--split', 'test')

suite = json.loads(gate.SUITE.read_text(encoding='utf-8'))
suite['cases'][1]['maximums']['requests'] += 1
tampered = Path(os.environ['TMPDIR']) / 'tampered-suite.json'
tampered.write_text(json.dumps(suite), encoding='utf-8')
results['tampered'] = cli('--suite', str(tampered))
print(json.dumps(results, sort_keys=True))
"""


@pytest.fixture(scope="module")
def replay(tmp_path_factory):
    state = tmp_path_factory.mktemp("deep-request-policy")
    result = subprocess.run(
        [sys.executable, "-c", _REPLAY],
        cwd=BACKEND,
        env={
            "HOME": str(state),
            "TMPDIR": str(state),
            "PATH": "/usr/bin:/bin",
            "CI": "true",
            "TZ": "UTC",
            "LANG": "C.UTF-8",
            "PYTHONHASHSEED": "17",
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": f"{BACKEND / 'src'}:{SCRIPT.parent}",
        },
        capture_output=True,
        check=False,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr.decode()
    assert not result.stderr
    return json.loads(result.stdout)


def _case(result, code):
    assert result["code"] == code, result["stderr"]
    assert not result["stderr"]
    content = json.loads(result["stdout"])
    assert content["mode"] == "synthetic_openai_sdk_transport"
    assert content["passed"] is (code == 0)
    (case,) = content["cases"]
    return case


@pytest.mark.parametrize(
    ("split", "requests", "dispatches", "tokens"),
    [("calibration", 3, 1, 75), ("test", 5, 2, 125)],
)
def test_distinct_frozen_splits_pass_the_sent_request_gate(
    replay, split, requests, dispatches, tokens
):
    result = replay[split]
    case = _case(result, 0)
    assert case["status"] == "evaluated"
    assert not case["failed_rules"] and not case["failed_budgets"]
    assert case["rule_total"] == 10
    assert case["metrics"]["requests"] == requests
    assert case["metrics"]["read_dispatches"] == dispatches
    assert case["metrics"]["fixture_tokens"] == tokens
    suite = json.loads(FIXTURE.read_text(encoding="utf-8"))
    prior_review = json.loads(MAP_TRANSITION.read_text(encoding="utf-8"))["reviewed"]["manifest"]
    reviewed = json.loads(CONTEXT_TRANSITION.read_text(encoding="utf-8"))["reviewed"]["manifest"]
    mapped = _case(replay[f"map-{split}"], 0)
    assert mapped["observed_manifest"] == prior_review["standard"]
    assert case | {"observed_manifest": mapped["observed_manifest"]} == mapped
    prior = _case(replay[f"previous-{split}"], 0)
    assert prior["observed_manifest"] == suite["reference_manifest"]
    assert case["observed_manifest"] == reviewed["standard"]
    assert case | {"observed_manifest": prior["observed_manifest"]} == prior
    groups = {row["split"]: row["group"] for row in suite["cases"]}
    assert groups["calibration"] != groups["test"]
    assert case["group"] == groups[split]
    private_fragments = (
        *(row[key] for row in suite["cases"] for key in ("question", "query")),
        "合成调查备忘",
        "search_knowledge",
        "fixture-entry",
        "fixture-model",
        "fixture:catalogue:from-search",
        "local-only-fixture",
        "deep-policy-fixture.invalid",
    )
    assert all(fragment not in result["stdout"] for fragment in private_fragments)


def test_discriminating_controls_and_unrelated_recipe_change(replay):
    stock = _case(replay["test"], 0)
    reference = json.loads(CONTEXT_TRANSITION.read_text(encoding="utf-8"))["reviewed"]["manifest"][
        "standard"
    ]
    assert stock["observed_manifest"] == reference
    adjacent = _case(replay["other-recipe"], 0)
    assert adjacent["observed_manifest"] != reference
    assert adjacent | {"observed_manifest": reference} == stock
    unknown = _case(replay["unknown-recipe"], 1)
    assert unknown["status"] == "blocked_authored_manifest"
    assert "metrics" not in unknown

    for control, bad_rule, bad_budgets in (
        ("sent-drift", "authored_stage_requests", []),
        ("drop-history", "continuation_keeps_failure_and_partial", []),
        ("extra-read", "precise_read_dispatch", ["fixture_tokens", "read_dispatches", "requests"]),
    ):
        case = _case(replay[control], 1)
        assert case["status"] == "evaluated"
        assert case["observed_manifest"] == reference
        assert bad_rule in case["failed_rules"]
        assert case["failed_budgets"] == bad_budgets
    padded = _case(replay["wire-padding"], 1)
    assert padded["observed_manifest"] == reference
    assert padded["failed_budgets"] == ["request_bytes"] and not padded["failed_rules"]


def test_edited_frozen_budget_is_refused_without_a_report(replay):
    assert replay["tampered"]["code"] == 2
    assert not replay["tampered"]["stdout"]


def test_delivery_backend_selection_does_not_skip_harness_changes():
    classify_ci = runpy.run_path(str(BACKEND.parent / "deploy" / "release_scope.py"))["classify_ci"]
    for path in (
        "backend/evals/agent_deep_sent_request_v1.json",
        "backend/scripts/evaluate_agent_deep_sent_request.py",
        "backend/tests/test_agent_deep_sent_request_evaluation.py",
        "backend/src/qunxue_api/adapters/research_agent/pydantic_runner.py",
        "backend/uv.lock",
    ):
        scope = classify_ci([path])
        assert scope["backend"] and not scope["frontend"], path
    assert not classify_ci(["docs/engineering/example.md"])["backend"]
    assert not classify_ci(["frontend/src/app/example.tsx"])["backend"]


def test_read_only_surface_rejects_any_extra_tool(monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPT.parent))
    validate = runpy.run_path(str(SCRIPT))["_same_read_only_tools"]
    allowed = json.loads(FIXTURE.read_text(encoding="utf-8"))["read_only_tools"]
    payload = {"tools": [{"function": {"name": name}} for name in allowed]}
    assert validate(payload, allowed)
    payload["tools"].append({"function": {"name": "unexpected_fixture_tool"}})
    assert not validate(payload, allowed)
