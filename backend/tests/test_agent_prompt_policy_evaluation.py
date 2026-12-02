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


def _invoke(tmp_path, args=(), *, seed=17, cli=True):
    return subprocess.run(
        [sys.executable, *([str(SCRIPT)] if cli else ["-c"]), *args],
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


@pytest.mark.parametrize(("split", "count"), [("calibration", 3), ("test", 5)])
def test_exact_reference_replays_byte_for_byte_without_raw_content(tmp_path, split, count):
    reference = json.loads(REFERENCE.read_text(encoding="utf-8"))
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    first = _invoke(tmp_path, ("--split", split), seed=19)
    second = _invoke(tmp_path, ("--split", split), seed=1789)
    assert first.stdout == second.stdout and first.returncode == second.returncode == 0
    assert hashlib.sha256(first.stdout).hexdigest() == reference[f"{split}_stdout_sha256"]
    report = _json(first)
    assert report["suite_sha256"] == reference["suite_sha256"]
    assert report["triggers"] == [] and report["passed"] is True
    assert report["status"] == "evaluated" and len(report["cases"]) == count
    assert all(case["rubric_passed"] == case["rubric_total"] == 9 for case in report["cases"])
    assert all(not case["failed_budgets"] for case in report["cases"])
    for case in suite["cases"]:
        if len(case["prompt"]) > 3:
            assert case["prompt"].encode() not in first.stdout
    assert "社会学学科 Agent".encode() not in first.stdout
    assert b"synthetic-fixture" not in first.stdout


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
        )
    )
    assert selected["status"] == "evaluated" and selected["passed"] is True
    assert selected["triggers"] == ["watched_source_changed"]
    assert selected["reference_manifest"] == selected["observed_manifest"]
    unknown = _json(_invoke(tmp_path, ("--when-changed",)))
    assert unknown["status"] == "evaluated"
    assert unknown["triggers"] == ["changed_file_inventory_unknown"]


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
    report = _json(_invoke(tmp_path, args), expected_exit=1)
    assert report["status"] == "evaluated" and report["passed"] is False
    assert report["triggers"] == ([trigger] if trigger else [])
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
    cosmetic = _invoke(tmp_path, ("--suite", str(copy)), seed=79)
    reference = json.loads(REFERENCE.read_text(encoding="utf-8"))
    assert cosmetic.returncode == 0
    assert hashlib.sha256(cosmetic.stdout).hexdigest() == reference["test_stdout_sha256"]
    data["cases"][0]["maximums"]["model_requests"] += 1
    copy.write_text(json.dumps(data), encoding="utf-8")
    tampered = _invoke(tmp_path, ("--suite", str(copy)))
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
