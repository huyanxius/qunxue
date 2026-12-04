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


class ResearchToolsWithTheoryPresentation(ResearchDocumentToolRegistry):
    """A persisted tool registry with two additional presentation observations."""

    def __init__(
        self,
        *,
        theory_presentations: SqliteTheoryPlanPresentations,
        canonical_draft: CanonicalTheoryDraft,
        **registry_options: Any,
    ) -> None:
        super().__init__(**registry_options)
        self._theory_presentations = theory_presentations
        self._canonical_draft = canonical_draft
        self._rendered_theory_plan: PendingTheoryPlanPresentation | None = None

    @property
    def theory_plan_display(self) -> str:
        # This getter is called by the application at the one server-rendering
        # point. Only the canonical tool on this instance can supply its result.
        display = super().theory_plan_display
        proposal = self._pending_theory_plan
        turn_id = self._agent_turn_id
        self._rendered_theory_plan = None
        if not display or proposal is None or turn_id is None or proposal.get("status") != "draft":
            return display
        owner, conversation_id, run_id = self._context()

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
        super().finalize_agent_turn(source_turn_id=source_turn_id)
        pending = self._rendered_theory_plan
        self._rendered_theory_plan = None
        if pending is not None:
            self._theory_presentations.record_completed(pending, turn_id=source_turn_id)
