"""Fingerprint only the Agent's authored prompt recipe, not any request content."""

import hashlib
import json
from collections.abc import Sequence
from typing import Any

from pydantic import BaseModel
from pydantic_ai import Agent
from pydantic_ai.toolsets import FunctionToolset

from qunxue_api.modules.agent_conversation import AgentPromptManifest

# Bump when a prepare hook or instruction callback changes behavior without
# changing its name or the static template. This is not an effective tool list.
_POLICY_REVISION = 1

type StaticPromptRecipe = tuple[
    str,
    Agent[Any, Any],
    str,
    tuple[tuple[str, str | None], ...],
    type[BaseModel] | None,
]


def static_prompt_manifest(recipes: Sequence[StaticPromptRecipe]) -> AgentPromptManifest | None:
    if not recipes:
        return None
    captured = []
    for role, agent, instructions, slots, output in recipes:
        toolsets = []
        for toolset in agent.toolsets:
            if not isinstance(toolset, FunctionToolset):
                # A dynamic/plugin toolset is outside this receipt's contract.
                return None
            tools = []
            for tool in toolset.tools.values():
                definition = tool.tool_def
                prepare_name = getattr(tool.prepare, "__name__", None)
                if tool.prepare is not None and not isinstance(prepare_name, str):
                    return None
                tools.append(
                    {
                        "name": definition.name,
                        "description": definition.description,
                        "parameters": definition.parameters_json_schema,
                        "returns": definition.return_schema,
                        "include_returns": definition.include_return_schema,
                        "strict": definition.strict,
                        "sequential": definition.sequential,
                        "kind": definition.kind,
                        "deferred": definition.defer_loading,
                        "prepare": prepare_name,
                    }
                )
            toolsets.append(tools)
        captured.append(
            {
                "role": role,
                "instructions": instructions,
                "instruction_slots": slots,
                "toolsets": toolsets,
                "output": "text" if output is None else output.model_json_schema(),
            }
        )
    encoded = json.dumps(
        {
            "schema": AgentPromptManifest.SCHEMA,
            "policy_revision": _POLICY_REVISION,
            "recipes": captured,
        },
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return AgentPromptManifest(hashlib.sha256(encoded).hexdigest())


def classroom_prompt_manifest(
    runner: AgentPromptManifest | None,
    authored_fragments: tuple[str, ...],
) -> AgentPromptManifest | None:
    """Bind the exact static classroom compiler output to a known runner recipe."""
    if runner is None:
        return None
    encoded = json.dumps(
        {
            "recipe": "classroom-execution-v1",
            "runner": runner.sha256,
            "fragments": authored_fragments,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return AgentPromptManifest(hashlib.sha256(encoded).hexdigest())
