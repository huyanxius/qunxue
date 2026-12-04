"""Observe actual rendered drafts without changing tools or turn finalization."""

from collections.abc import Callable
from typing import Any
from uuid import UUID

from qunxue_api.adapters.sqlite.agent_theory_presentation import (
    PendingTheoryPlanPresentation,
    SqliteTheoryPlanPresentations,
)
from qunxue_api.modules.theory_matching import MatchRunSnapshot

from .document_tools import ResearchDocumentToolRegistry

type CanonicalTheoryDraft = Callable[[MatchRunSnapshot, dict[str, object]], tuple[str, str]]


class ResearchToolsWithTheoryPresentation:
    """Observe two turn milestones without changing the registry or its factory."""

    __slots__ = ("_registry", "_theory_presentations", "_canonical_draft", "_rendered_theory_plan")

    def __init__(
        self,
        registry: ResearchDocumentToolRegistry,
        *,
        theory_presentations: SqliteTheoryPlanPresentations,
        canonical_draft: CanonicalTheoryDraft,
    ) -> None:
        self._registry = registry
        self._theory_presentations = theory_presentations
        self._canonical_draft = canonical_draft
        self._rendered_theory_plan: PendingTheoryPlanPresentation | None = None

    def __getattr__(self, name: str) -> Any:
        return getattr(object.__getattribute__(self, "_registry"), name)

    def __setattr__(self, name: str, value: object) -> None:
        if name in self.__slots__:
            object.__setattr__(self, name, value)
        else:
            # The runtime populates normal tool state (memory, checkpoint,
            # evidence and course context); it must reach the same registry.
            setattr(self._registry, name, value)

    @property
    def theory_plan_display(self) -> str:
        # This getter is called by the application at the one server-rendering
        # point. Only the canonical tool on this instance can supply its result.
        display = self._registry.theory_plan_display
        proposal = self._registry._pending_theory_plan
        turn_id = self._registry._agent_turn_id
        self._rendered_theory_plan = None
        if not display or proposal is None or turn_id is None or proposal.get("status") != "draft":
            return display
        owner, conversation_id, run_id = self._registry._context()

        def is_canonical(match: MatchRunSnapshot) -> bool:
            content = proposal.get("content")
            if not isinstance(content, dict) or proposal.get("match_run_id") != str(
                match.match_run_id
            ):
                return False
            content_hash, canonical_display = self._canonical_draft(match, content)
            return proposal.get("content_hash") == content_hash and display == canonical_display

        self._rendered_theory_plan = self._theory_presentations.capture_render(
            owner=owner,
            conversation=conversation_id,
            run_id=run_id,
            turn_id=turn_id,
            display=display,
            proposal=proposal,
            is_canonical=is_canonical,
        )
        return display

    def finalize_agent_turn(self, *, source_turn_id: UUID) -> None:
        # The existing research-start callback and its ordering are unchanged.
        self._registry.finalize_agent_turn(source_turn_id=source_turn_id)
        pending = self._rendered_theory_plan
        self._rendered_theory_plan = None
        if pending is not None:
            self._theory_presentations.record_completed(pending, turn_id=source_turn_id)
