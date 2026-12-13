"""R47b CLI receipts and fail-closed controls under the locked backend interpreter."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
SCRIPT = BACKEND / "scripts" / "evaluate_agent_prompt_policy.py"
SUITE = BACKEND / "evals" / "agent_prompt_policy_v1.json"
REFERENCE = BACKEND / "evals" / "agent_prompt_policy_v1_reference.json"
REPLAY_V2 = BACKEND / "evals" / "agent_prompt_policy_v1_recipe_v2_transition.json"
REPLAY_V3 = BACKEND / "evals" / "agent_prompt_policy_v1_recipe_v3_transition.json"
REPLAY = BACKEND / "evals" / "agent_prompt_policy_v1_recipe_v4_transition.json"

# Test-only projection replays the original receipt scope, not an old executable.
# The current full recipe is independently required to match the reviewed pair.
_PROJECT_RECIPE = """
import sys
sys.path.insert(0, "scripts")
sys.path.insert(0, "tests")
from agent_prompt_recipe_history import before_context
import evaluate_agent_prompt_policy as gate

mode = sys.argv.pop(1)
original = gate._runner_pair
deep_slots = (
    "deep_research.investigation.user_suffix",
    "deep_research.review.user_prefix",
    "deep_research.continuation.user",
)
map_slots = ("research_map.user_prefix", "research_map.user_suffix")

def project_pair(control):
    runners = original(control)
    if mode == "missing-classroom":
        del runners["classroom"]
    for name, runner in runners.items():
        if mode in {"historical", "deep-v2", "map-v3", f"old-{name}"}:
            runner._prompt_recipes = before_context(runner)
        role, agent, literal, slots, output = runner._prompt_recipes[0]
        if mode in {"historical", "deep-v2", f"old-{name}"}:
            expected = map_slots if name == "standard" else ()
            assert tuple(key for key, _ in slots if key in map_slots) == expected
            slots = tuple(item for item in slots if item[0] not in map_slots)
        if mode in {"historical", f"old-{name}"}:
            assert tuple(key for key, _ in slots if key in deep_slots) == deep_slots
            slots = tuple(item for item in slots if item[0] not in deep_slots)
        elif name in mode.split(","):
            # Frozen v1 cases do not use this stage; the full provenance must still change.
            slots = tuple(
                (key, fragment + "。") if key == deep_slots[1] else (key, fragment)
                for key, fragment in slots
            )
        runner._prompt_recipes[0] = (role, agent, literal, slots, output)
    return runners

gate._runner_pair = project_pair
raise SystemExit(gate.main())
"""


def _invoke(tmp_path, args=(), *, seed=17, cli=True, projection=None):
    entry = [str(SCRIPT)] if cli else ["-c"]
    if projection is not None:
        assert cli
        entry = ["-c", _PROJECT_RECIPE, projection]
    return subprocess.run(
        [sys.executable, *entry, *args],
        cwd=BACKEND,
        env={
            "HOME": str(tmp_path),
            "TMPDIR": str(tmp_path),
            "PATH": "/usr/bin:/bin",
            "CI": "true",
            "TZ": "UTC",
            "LANG": "C.UTF-8",
            "PYTHONHASHSEED": str(seed),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": str(BACKEND / "src"),
        },
        capture_output=True,
        check=False,
        timeout=60,
    )


def _json(receipt, *, expected_exit=0):
    assert receipt.returncode == expected_exit, receipt.stderr.decode()
    return json.loads(receipt.stdout)


def _exact_replay(receipt, split, *, recipe="v4"):
    if recipe == "v1":
        reference = json.loads(REFERENCE.read_text(encoding="utf-8"))
        suite = json.loads(SUITE.read_text(encoding="utf-8"))
        wanted = suite["reference_manifest"]
        wanted_stdout = reference[f"{split}_stdout_sha256"]
        suite_sha = reference["suite_sha256"]
    else:
        transition = {"v2": REPLAY_V2, "v3": REPLAY_V3, "v4": REPLAY}[recipe]
        replay = json.loads(transition.read_text(encoding="utf-8"))
        wanted = replay["reviewed"]["manifest"]
        wanted_stdout = replay["reviewed"]["stdout_sha256"][split]
        suite_sha = replay["suite_sha256"]
    report = _json(receipt)
    assert report["observed_manifest"] == wanted, "unreviewed full authored manifest pair"
    assert report["suite_sha256"] == suite_sha
    assert report["triggers"] == ([] if recipe == "v1" else ["manifest_changed"])
    assert hashlib.sha256(receipt.stdout).hexdigest() == wanted_stdout
    assert report["status"] == "evaluated" and report["passed"] is True
    return report


def test_additive_receipts_bind_the_original_frozen_reference():
    replay = json.loads(REPLAY_V2.read_text(encoding="utf-8"))
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    reference = json.loads(REFERENCE.read_text(encoding="utf-8"))
    assert replay["kind"] == "r47a-deep-authored-replay-v1"
    assert replay["suite_sha256"] == reference["suite_sha256"]
    assert replay["baseline"]["manifest"] == suite["reference_manifest"]
    assert replay["baseline"]["stdout_sha256"] == {
        split: reference[f"{split}_stdout_sha256"] for split in ("calibration", "test")
    }
    baseline = replay["baseline"]["manifest"]
    reviewed = replay["reviewed"]["manifest"]
    assert set(reviewed) == set(baseline) == {"standard", "classroom"}
    assert all(reviewed[role] != baseline[role] for role in reviewed)
    current = json.loads(REPLAY_V3.read_text(encoding="utf-8"))
    assert current["kind"] == "r47a-map-authored-replay-v1"
    assert current["suite_sha256"] == replay["suite_sha256"]
    assert current["baseline"]["manifest"] == reviewed
    assert current["baseline"]["stdout_sha256"] == replay["reviewed"]["stdout_sha256"]
    latest = current["reviewed"]["manifest"]
    assert set(latest) == set(reviewed)
    assert latest["standard"] != reviewed["standard"]
    assert latest["classroom"] == reviewed["classroom"]

    context = json.loads(REPLAY.read_text(encoding="utf-8"))
    assert context["kind"] == "r47a-context-authored-replay-v1"
    assert context["suite_sha256"] == current["suite_sha256"]
    for key in ("manifest", "stdout_sha256", "runner_git_blob"):
        assert context["baseline"][key] == current["reviewed"][key]
    expanded = context["reviewed"]["manifest"]
    assert set(expanded) == set(latest)
    assert expanded["standard"] != latest["standard"]
    assert expanded["classroom"] == latest["classroom"]


@pytest.mark.parametrize(("split", "count"), [("calibration", 3), ("test", 5)])
def test_exact_reference_replays_byte_for_byte_without_raw_content(tmp_path, split, count):
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    reports = []
    for recipe, projection in (
        ("v1", "historical"), ("v2", "deep-v2"), ("v3", "map-v3"), ("v4", None),
    ):
        first = _invoke(tmp_path, ("--split", split), seed=19, projection=projection)
        second = _invoke(tmp_path, ("--split", split), seed=1789, projection=projection)
        assert first.stdout == second.stdout and first.returncode == second.returncode == 0
        report = _exact_replay(first, split, recipe=recipe)
        assert report["reference_manifest"] == suite["reference_manifest"]
        assert len(report["cases"]) == count
        assert all(case["rubric_passed"] == case["rubric_total"] == 9 for case in report["cases"])
        assert all(not case["failed_budgets"] for case in report["cases"])
        for case in suite["cases"]:
            if len(case["prompt"]) > 3:
                assert case["prompt"].encode() not in first.stdout
        assert "社会学学科 Agent".encode() not in first.stdout
        assert b"synthetic-fixture" not in first.stdout
        reports.append(report)
    original, deep, mapped, latest = reports
    assert {key for key in original if original[key] != deep[key]} == {
        "observed_manifest", "triggers",
    }
    assert {key for key in deep if deep[key] != mapped[key]} == {"observed_manifest"}
    assert {key for key in mapped if mapped[key] != latest[key]} == {"observed_manifest"}


@pytest.mark.parametrize("changed", ["standard", "classroom", "standard,classroom"])
def test_unknown_pair_can_evaluate_but_cannot_pass_exact_replay(tmp_path, changed):
    frozen = _invoke(
        tmp_path, ("--when-changed", "--paths-complete", "--changed-file", "docs/unrelated.md"),
        projection=changed,
    )
    report = _json(frozen)
    assert report["status"] == "evaluated" and report["passed"] is True
    assert report["triggers"] == ["manifest_changed"]
    reviewed = json.loads(REPLAY.read_text(encoding="utf-8"))["reviewed"]["manifest"]
    observed = report["observed_manifest"]
    drifted_roles = {role for role in reviewed if observed[role] != reviewed[role]}
    assert drifted_roles == set(changed.split(","))
    with pytest.raises(AssertionError, match="unreviewed full authored manifest pair"):
        _exact_replay(frozen, "test")


@pytest.mark.parametrize("projection", ["old-classroom", "old-standard", "missing-classroom"])
def test_held_out_cut_cannot_accept_a_mixed_pair_or_a_missing_role(tmp_path, projection):
    run = _invoke(tmp_path, ("--split", "test"), projection=projection)
    report = _json(run)
    assert report["status"] == "evaluated" and report["passed"] is True
    assert len(report["cases"]) == 5 and report["triggers"] == ["manifest_changed"]
    expected = dict(json.loads(REPLAY.read_text(encoding="utf-8"))["reviewed"]["manifest"])
    kind, role = projection.split("-", 1)
    if kind == "old":
        replay_v2 = json.loads(REPLAY_V2.read_text(encoding="utf-8"))
        expected[role] = replay_v2["baseline"]["manifest"][role]
    else:
        del expected[role]
    assert report["observed_manifest"] == expected
    with pytest.raises(AssertionError, match="unreviewed full authored manifest pair"):
        _exact_replay(run, "test")


@pytest.mark.parametrize(
    ("recipe", "projection"), [("v1", "historical"), ("v2", "deep-v2"), ("v3", "map-v3")]
)
def test_historical_pair_cannot_stand_in_for_current_runs(tmp_path, recipe, projection):
    frozen = _invoke(tmp_path, projection=projection)
    _exact_replay(frozen, "test", recipe=recipe)
    with pytest.raises(AssertionError, match="unreviewed full authored manifest pair"):
        _exact_replay(frozen, "test")


def test_calibration_and_heldout_groups_are_disjoint():
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    cases = suite["cases"]
    assert len({case["id"] for case in cases}) == len(cases)
    assert len({case["group"] for case in cases}) == len(cases)
    assert {case["split"] for case in cases} == {"calibration", "test"}


def test_public_citation_keeps_read_only_web_surface_after_lookup(tmp_path):
    # Supplemental policy regression, not a change to either frozen split.
    code = """
import sys
sys.path.insert(0, 'scripts')
import evaluate_agent_prompt_policy as gate
sys.addaudithook(gate._deny_network)

reference = next(
    case for case in gate._frozen_suite(gate.SUITE)['cases']
    if case['id'] == 'test-citation-replay-boundary'
)
# Permit reading a known URL but keep web search hidden in both model calls.
# The synthetic driver still dispatches only the public knowledge lookup.
case = {
    **reference,
    'profile': 'known_url_only',
    'visible': [*reference['visible'], 'read_web_page'],
    'hidden': [name for name in reference['hidden'] if name != 'read_web_page'],
}
observed, rules = gate._observe(case, gate._new_runner(direct_task=False), control='unchanged')
assert observed['runner_error'] is None, observed['runner_error']
failed = [name for name, passed in rules.items() if not passed]
assert not failed, f'policy violations: {failed}'
metrics = observed['metrics']
assert (metrics['model_requests'], metrics['tool_dispatches']) == (2, 1)
assert all(metrics[name] <= cap for name, cap in reference['maximums'].items()), metrics
"""
    receipt = _invoke(tmp_path, (code,), cli=False)
    assert receipt.returncode == 0, receipt.stderr.decode()


def test_same_marker_with_a_relevant_source_does_not_skip(tmp_path):
    skipped = _json(
        _invoke(
            tmp_path,
            ("--when-changed", "--paths-complete", "--changed-file", "docs/unrelated.md"),
            projection="historical",
        )
    )
    assert skipped["status"] == "skipped_unchanged" and skipped["passed"] is None
    assert "cases" not in skipped and skipped["triggers"] == []
    selected = _json(
        _invoke(
            tmp_path,
            (
                "--when-changed",
                "--paths-complete",
                "--changed-file",
                "backend/src/qunxue_api/adapters/research_agent/pydantic_runner.py",
            ),
            projection="historical",
        )
    )
    assert selected["status"] == "evaluated" and selected["passed"] is True
    assert selected["triggers"] == ["watched_source_changed"]
    assert selected["reference_manifest"] == selected["observed_manifest"]
    unknown = _json(_invoke(tmp_path, ("--when-changed",), projection="historical"))
    assert unknown["status"] == "evaluated"
    assert unknown["triggers"] == ["changed_file_inventory_unknown"]


    # A reviewed new pair still differs from the frozen v1 reference.
    new = _invoke(
        tmp_path, ("--when-changed", "--paths-complete", "--changed-file", "docs/unrelated.md"),
    )
    _exact_replay(new, "test")
    rerun = _json(_invoke(tmp_path, ("--when-changed",)))
    assert rerun["status"] == "evaluated" and rerun["passed"] is True
    assert rerun["triggers"] == ["manifest_changed", "changed_file_inventory_unknown"]


@pytest.mark.parametrize(
    ("control", "rubric", "budget", "trigger"),
    [
        ("known-bad", "required_tools", None, "manifest_changed"),
        ("reordered", "ordered_tools", None, "manifest_changed"),
        ("over-budget", "dispatch_sequence", "model_requests", None),
    ],
)
def test_bad_and_reordered_controls_fail_without_outbound_models(
    tmp_path, control, rubric, budget, trigger
):
    args = ["--control", control]
    if trigger:
        args += ["--when-changed", "--paths-complete"]
    old = _json(_invoke(tmp_path, args, projection="historical"), expected_exit=1)
    report = _json(_invoke(tmp_path, args), expected_exit=1)
    assert old["triggers"] == ([trigger] if trigger else [])
    assert report["triggers"] == ["manifest_changed"]
    assert report["status"] == "evaluated" and report["passed"] is False
    assert report["cases"] == old["cases"]
    assert any(rubric in case["failed_rubric"] for case in report["cases"])
    assert all(case["runner_error"] is None for case in report["cases"])
    if budget:
        assert any(budget in case["failed_budgets"] for case in report["cases"])


def test_cosmetic_object_reorder_is_identical_but_frozen_budget_edit_rejected(tmp_path):
    def reorder(value):
        if isinstance(value, dict):
            return {key: reorder(value[key]) for key in reversed(tuple(value))}
        if isinstance(value, list):
            return [reorder(item) for item in value]
        return value

    copy = tmp_path / "suite.json"
    data = reorder(json.loads(SUITE.read_text(encoding="utf-8")))
    copy.write_text(json.dumps(data), encoding="utf-8")
    for recipe, projection in (
        ("v1", "historical"), ("v2", "deep-v2"), ("v3", "map-v3"), ("v4", None),
    ):
        cosmetic = _invoke(tmp_path, ("--suite", str(copy)), seed=79, projection=projection)
        _exact_replay(cosmetic, "test", recipe=recipe)
    data["cases"][0]["maximums"]["model_requests"] += 1
    copy.write_text(json.dumps(data), encoding="utf-8")
    for projection in ("historical", "deep-v2", "map-v3", None):
        tampered = _invoke(tmp_path, ("--suite", str(copy)), projection=projection)
        assert tampered.returncode == 2 and b"fixture_pin_mismatch" in tampered.stderr
        assert not tampered.stdout


def test_unknown_marker_blocks_and_socket_guard_allows_no_ip(tmp_path):
    code = """
import socket
import sys
from types import SimpleNamespace
sys.path.insert(0, 'scripts')
import evaluate_agent_prompt_policy as gate
gate._runner_pair = lambda _: {'standard': SimpleNamespace(initial_prompt_manifest=lambda: None)}
result = gate.evaluate(
    gate._frozen_suite(gate.SUITE), split='test', control='unchanged',
    changed_files=(), when_changed=True, paths_complete=True,
)
assert result['status'] == 'blocked_unknown_manifest' and result['passed'] is False
assert 'cases' not in result
sys.addaudithook(gate._deny_network)
for family in (socket.AF_INET, socket.AF_INET6):
    try:
        socket.socket(family)
    except RuntimeError as error:
        assert str(error) == 'offline_fixture_socket_blocked'
    else:
        raise AssertionError('IP socket was not blocked')
try:
    socket.getaddrinfo('never-contacted.invalid', 443)
except RuntimeError as error:
    assert str(error) == 'offline_fixture_dns_blocked'
else:
    raise AssertionError('DNS was not blocked')
left, right = socket.socketpair()
left.close()
right.close()
"""
    receipt = _invoke(tmp_path, (code,), cli=False)
    assert receipt.returncode == 0, receipt.stderr.decode()
