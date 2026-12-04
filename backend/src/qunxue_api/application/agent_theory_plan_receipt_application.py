"""Apply only an authenticated, version-bound human receipt; no Agent invocation."""

from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from qunxue_api.application.agent_research_workflow import _plan_display, _plan_hash
from qunxue_api.application.agent_theory_plan_confirmation import (
    TheoryPlanConfirmationApplication,
    _request_hash,
)
from qunxue_api.application.theory_matching import (
    TheoryMatchingApplication,
    _decision_draft_hash_payload,
    _draft_snapshot_hash_payload,
)
from qunxue_api.modules.agent_conversation import (
    TheoryPlanConfirmationConflict,
    TheoryPlanConfirmationScope,
    TheoryPlanConfirmationScopeNotFound,
    TheoryPlanConfirmationStore,
    TheoryPlanReceipt,
    TheoryPlanReceiptRecord,
)
from qunxue_api.modules.theory_matching import (
    MatchCompletionBasis,
    MatchRunSnapshot,
    TheoryDecisionAction,
    TheoryDecisionCommand,
    TheoryDecisionDraftSnapshot,
    TheoryDecisionSetSnapshot,
    TheoryRelationCommand,
    TheoryUseAssignment,
)


class TheoryPlanReceiptApplicationStore(TheoryPlanConfirmationStore, Protocol):
    def bound_receipt(
        self, scope: TheoryPlanConfirmationScope, receipt_id: UUID, idempotency_key: str,
    ) -> TheoryPlanReceiptRecord: ...

    def proposal_output(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
    ) -> dict[str, object]: ...

    def previous_application(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
    ) -> tuple[UUID, UUID] | None: ...

    def record_application(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
        *, theory_plan_id: UUID, decision_set_id: UUID,
    ) -> None: ...


@dataclass(frozen=True, slots=True)
class AppliedTheoryPlanReceipt:
    theory_plan_id: UUID
    created: bool


class TheoryPlanReceiptApplication:
    def __init__(
        self,
        transaction: Callable[[], AbstractContextManager[
            tuple[TheoryPlanReceiptApplicationStore, TheoryMatchingApplication]
        ]],
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._transaction = transaction
        self._clock = clock

    def apply(
        self, scope: TheoryPlanConfirmationScope, session_id: UUID,
        receipt_id: UUID, idempotency_key: str,
    ) -> AppliedTheoryPlanReceipt:
        with self._transaction() as (store, matching):
            now = self._clock()
            TheoryPlanConfirmationApplication._authorize(store, scope, session_id, now)
            receipt = store.bound_receipt(scope, receipt_id, idempotency_key)
            evidence = receipt.evidence
            if (
                receipt.receipt.revoked_at is not None
                or receipt.request_hash
                != _request_hash(scope, evidence.presentation, evidence.release_hash)
            ):
                raise TheoryPlanConfirmationConflict
            historical = store.previous_application(scope, receipt)
            try:
                if historical is not None:
                    theory_plan_id, decision_set_id = historical
                    plan = matching.get_confirmed_plan(
                        user_id=scope.user_id, theory_plan_id=theory_plan_id,
                    )
                    if (
                        plan.task_id != scope.task_id
                        or plan.decision_set_id != decision_set_id
                        or plan.match_run_id != evidence.presentation.match_run_id
                        or plan.knowledge_release.content_hash != evidence.release_hash
                        or plan.idempotency_key != f"agent-receipt-plan:{receipt_id}"
                    ):
                        raise TheoryPlanConfirmationConflict
                    return AppliedTheoryPlanReceipt(theory_plan_id, created=False)

                # All authority checks happen in the same immediate transaction as
                # these writes. A stale/revoked receipt cannot retry a legacy save.
                if store.current_presentation(scope, now=now) != evidence:
                    raise TheoryPlanConfirmationConflict
                match = matching.get(evidence.presentation.match_run_id, user_id=scope.user_id)
                proposal = store.proposal_output(scope, receipt)
                commands = _canonical_commands(match, proposal, evidence.presentation.proposal_hash)
                draft = matching.get_decision_draft(
                    user_id=scope.user_id, match_run_id=match.match_run_id,
                )
                if draft is not None and not commands.matches_draft(draft, match):
                    raise TheoryPlanConfirmationConflict
                decisions = matching.list_decisions(
                    user_id=scope.user_id, match_run_id=match.match_run_id,
                )
                if decisions:
                    decision = decisions[0]
                    if draft is None or not commands.matches_decisions(decision, draft):
                        raise TheoryPlanConfirmationConflict
                else:
                    decision = matching.record_decisions(
                        user_id=scope.user_id, match_run_id=match.match_run_id,
                        expected_version=match.version, completion_basis=match.completion_basis,
                        expected_draft_version=draft.version if draft is not None else 0,
                        decisions=commands.decisions, use_assignments=commands.assignments,
                        relations=commands.relations,
                        idempotency_key=f"agent-receipt-decisions:{receipt_id}",
                    )
                plan = matching.confirm_plan(
                    user_id=scope.user_id, decision_set_id=decision.decision_set_id,
                    expected_version=decision.version,
                    idempotency_key=f"agent-receipt-plan:{receipt_id}",
                )
                # The formal writer may read a prior identical application. It
                # cannot claim that an unrelated human request consumed this receipt.
                if plan.idempotency_key != f"agent-receipt-plan:{receipt_id}":
                    raise TheoryPlanConfirmationConflict
                store.record_application(
                    scope, receipt, theory_plan_id=plan.theory_plan_id,
                    decision_set_id=plan.decision_set_id,
                )
                return AppliedTheoryPlanReceipt(plan.theory_plan_id, created=True)
            except (KeyError, TypeError, ValueError, LookupError):
                # Matching guards and malformed persisted content are public
                # conflicts, not disclosure of user choices or source text.
                raise TheoryPlanConfirmationConflict from None

    def revoke(
        self, scope: TheoryPlanConfirmationScope, session_id: UUID,
        receipt_id: UUID, idempotency_key: str,
    ) -> TheoryPlanReceipt:
        with self._transaction() as (store, _):
            now = self._clock()
            TheoryPlanConfirmationApplication._authorize(store, scope, session_id, now)
            store.bound_receipt(scope, receipt_id, idempotency_key)
            result = store.revoke(scope, receipt_id, now=now)
            if result is None:
                raise TheoryPlanConfirmationScopeNotFound
            return result


@dataclass(frozen=True, slots=True)
class _Commands:
    decisions: tuple[TheoryDecisionCommand, ...]
    assignments: tuple[TheoryUseAssignment, ...]
    relations: tuple[TheoryRelationCommand, ...]

    def matches_draft(self, draft: TheoryDecisionDraftSnapshot, match: MatchRunSnapshot) -> bool:
        # Compare the writer's canonical draft bytes (including acknowledged
        # coverage), so the Agent never overwrites a different human draft.
        partial = match.completion_basis is MatchCompletionBasis.PARTIAL_WITH_USER_ACK
        return _draft_snapshot_hash_payload(draft) == _decision_draft_hash_payload(
            match_run_id=match.match_run_id, expected_match_run_version=match.version,
            completion_basis=match.completion_basis, decisions=self.decisions,
            use_assignments=self.assignments, relations=self.relations,
            acknowledged_candidate_ids=tuple(x.candidate_id for x in match.candidates)
            if partial else (),
            failed_candidate_ids=match.failed_candidate_ids if partial else (),
            partial_completion_acknowledgement_reason=match.partial_completion_acknowledgement_reason
            if partial else None,
        )

    def matches_decisions(
        self, decision: TheoryDecisionSetSnapshot, draft: TheoryDecisionDraftSnapshot,
    ) -> bool:
        return (
            decision.draft_version == draft.version
            and decision.use_assignments == self.assignments
            and tuple(TheoryDecisionCommand(
                x.candidate_id, x.candidate_version, x.action, x.reason,
                x.related_source_ids, x.revised_applicability, x.related_candidate_ids,
            ) for x in decision.decisions) == self.decisions
            and tuple(TheoryRelationCommand(
                x.candidate_ids, x.relation_kind, x.explanation, x.premise_compatibility,
                x.supporting_evidence, x.excluding_evidence, x.distinguishing_evidence,
            ) for x in decision.relations) == self.relations
        )


def _canonical_commands(
    match: MatchRunSnapshot, proposal: dict[str, object], proposal_hash: str,
) -> _Commands:
    content = proposal.get("content")
    if (
        not isinstance(content, dict)
        or set(content) != {"decisions", "use_assignments", "relations"}
        or _plan_hash(match, content) != proposal_hash
        or _plan_display(match, content) != proposal.get("display_text")
    ):
        raise TheoryPlanConfirmationConflict
    versions = {item.candidate_id: item.candidate_version for item in match.candidates}

    def decision(item: dict[str, object]) -> TheoryDecisionCommand:
        candidate = UUID(_text(item["candidate_id"]))
        return TheoryDecisionCommand(
            candidate_id=candidate, candidate_version=versions[candidate],
            action=TheoryDecisionAction(_text(item["action"])), reason=_text(item["reason"]),
            related_source_ids=_strings(item.get("related_source_ids", [])),
            revised_applicability=_text(item["revised_applicability"])
            if item.get("revised_applicability") is not None else None,
            related_candidate_ids=tuple(UUID(v) for v in _strings(
                item.get("related_candidate_ids", [])
            )),
        )

    return _Commands(
        tuple(decision(item) for item in _rows(content["decisions"])),
        tuple(TheoryUseAssignment(
            UUID(_text(item["candidate_id"])), _text(item["role_code"]),
            _text(item["responsibility"]),
        ) for item in _rows(content["use_assignments"])),
        tuple(TheoryRelationCommand(
            candidate_ids=tuple(UUID(v) for v in _strings(item["candidate_ids"])),
            relation_kind=_text(item["relation_kind"]), explanation=_text(item["explanation"]),
            premise_compatibility=_text(item["premise_compatibility"]),
            supporting_evidence=_strings(item.get("supporting_evidence", [])),
            excluding_evidence=_strings(item.get("excluding_evidence", [])),
            distinguishing_evidence=_strings(item.get("distinguishing_evidence", [])),
        ) for item in _rows(content["relations"])),
    )


def _text(value: object) -> str:
    if not isinstance(value, str):
        raise TheoryPlanConfirmationConflict
    return value


def _strings(value: object) -> tuple[str, ...]:
    if not isinstance(value, list):
        raise TheoryPlanConfirmationConflict
    return tuple(_text(item) for item in value)


def _rows(value: object) -> tuple[dict[str, object], ...]:
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise TheoryPlanConfirmationConflict
    return tuple(value)
