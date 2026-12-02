"""Exercise the deep-research request budget independently of the frozen v1 cases."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from contextlib import suppress
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
STAGES = ("investigate", "review", "continue")
REPLIES = ("Synthetic internal evidence gap", "First part of report. ", "Final part of report.")


def test_deep_research_cannot_reset_request_budget_at_a_phase_boundary(tmp_path):
    # Separate process: the installed socket/DNS fence is permanent.
    receipt = subprocess.run(
        [sys.executable, str(Path(__file__).resolve())],
        env={
            "HOME": str(tmp_path),
            "TMPDIR": str(tmp_path),
            "PATH": "/usr/bin:/bin",
            "CI": "true",
            "TZ": "UTC",
            "LANG": "C.UTF-8",
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": os.pathsep.join(str(BACKEND / path) for path in ("src", "scripts")),
        },
        cwd=BACKEND,
        capture_output=True,
        check=False,
        timeout=60,
    )
    assert receipt.returncode == 0, receipt.stderr.decode()
    assert json.loads(receipt.stdout) == [
        {"cap": 1, "callbacks": ["investigate"], "outcome": "limited", "usage": None},
        {"cap": 2, "callbacks": ["investigate", "review"], "outcome": "limited", "usage": None},
        {"cap": 3, "callbacks": list(STAGES), "outcome": "complete", "usage": [33, 15]},
    ]


def _observe(cap: int) -> dict:
    from evaluate_agent_prompt_policy import FixtureTools, _new_runner
    from pydantic_ai.exceptions import UsageLimitExceeded
    from pydantic_ai.messages import ModelResponse, TextPart
    from pydantic_ai.models.function import FunctionModel
    from pydantic_ai.usage import RequestUsage, UsageLimits

    runner = _new_runner(direct_task=False)
    # Lower only the disposable runner's cap to reach both real boundaries
    # with three callbacks and no tool dispatches.
    runner._deep_research_usage_limits = UsageLimits(request_limit=cap, tool_calls_limit=0)
    tools = FixtureTools("closed")
    tools.deep_research_enabled = True
    callbacks = []

    def respond(messages, _info):
        index = len(callbacks)
        if index >= len(STAGES):
            raise AssertionError("unexpected extra synthetic model callback")
        history = tuple(
            part.content
            for message in messages
            for part in message.parts
            if isinstance(part, TextPart)
        )
        assert history == REPLIES[:index], "missing prior phase in the next model request"
        callbacks.append(STAGES[index])
        return ModelResponse(
            parts=[TextPart(REPLIES[index])],
            finish_reason="length" if index == 1 else "stop",
            usage=RequestUsage(input_tokens=11, output_tokens=5),
        )

    result = None
    with runner._agent.override(model=FunctionModel(respond)), suppress(UsageLimitExceeded):
        result = runner.run(
            prompt="已确认合成提案：核查校内出行方式",
            conversation=(),
            tools=tools,
        )
    assert not tools.dispatched, "synthetic budget probe dispatched a tool"
    if result is not None:
        assert result.answer == "".join(REPLIES[1:]), "incorrect visible report"
        assert not result.citations, "synthetic budget probe created a citation"
    return {
        "cap": cap,
        "callbacks": callbacks,
        "outcome": "limited" if result is None else "complete",
        "usage": None if result is None else [result.input_tokens, result.output_tokens],
    }


if __name__ == "__main__":
    from evaluate_agent_prompt_policy import _deny_network

    sys.addaudithook(_deny_network)
    print(json.dumps([_observe(cap) for cap in (1, 2, 3)]))
