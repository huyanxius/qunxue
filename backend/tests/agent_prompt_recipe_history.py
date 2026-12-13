"""Project only the reviewed v4 additions for historical, offline gate replay."""

# Spell these out rather than using the implementation's list: a new slot may
# never disappear from an older comparison without an explicit transition.
MEMORY = ("memory.prefix", "memory.suffix", "memory.notice")
ADDED = {
    "answer": (
        "turn.selected_focus",
        "turn.skip",
        "turn.confirmed_focus",
        "turn.execute",
        "turn.proposal",
        "turn.no_context",
        "turn.conversation",
        "context.document_prefix",
        "context.document_suffix",
        "context.shared",
        "context.materials_prefix",
        "context.materials_suffix",
        "context.evidence_prefix",
        "context.evidence_suffix",
        "context.receipt",
        "context.ask_question",
        "context.ask_choices",
        *MEMORY,
    ),
    "planning": ("planner.required", "planner.skip", "planner.choices", "planner.plan", *MEMORY),
}


def before_context(runner):
    result = []
    for role, agent, text, slots, output in runner._prompt_recipes:
        known = ADDED.get(role, ())
        expected = known if runner._task_agent is None else ()
        assert tuple(key for key, _ in slots if key in known) == expected
        retained = tuple(slot for slot in slots if slot[0] not in expected)
        result.append((role, agent, text, retained, output))
    return result
