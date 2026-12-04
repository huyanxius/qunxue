"""Bind formal application to the existing receipt and its completed source run."""

import json
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select, update

from qunxue_api.adapters.sqlite.agent_conversation_model import (
    AgentConversationRow,
    AgentMessageRow,
    AgentRunRow,
)
from qunxue_api.adapters.sqlite.agent_theory_plan_confirmation import (
    SqliteTheoryPlanConfirmationStore,
    _owned,
    _receipt_record,
)
from qunxue_api.adapters.sqlite.agent_theory_plan_confirmation_receipt_model import (
    agent_theory_plan_confirmation_receipts as receipts,
)
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.modules.agent_conversation import (
    TheoryPlanConfirmationConflict,
    TheoryPlanConfirmationIdempotencyConflict,
    TheoryPlanConfirmationScope,
    TheoryPlanConfirmationScopeNotFound,
    TheoryPlanReceiptRecord,
)
from qunxue_api.modules.research_intake import ProjectLifecycleStatus

_JOURNAL = "_human_theory_plan_receipt_application"
_JOURNAL_PATH = f"$.{_JOURNAL}"


class _AppliedReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal[1]
    receipt_id: UUID
    request_hash: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    theory_plan_id: UUID
    decision_set_id: UUID


class SqliteTheoryPlanReceiptApplicationStore(SqliteTheoryPlanConfirmationStore):
    def bound_receipt(
        self, scope: TheoryPlanConfirmationScope, receipt_id: UUID, idempotency_key: str,
    ) -> TheoryPlanReceiptRecord:
        row = self._session.execute(
            select(receipts).where(*_owned(scope), receipts.c.receipt_id == str(receipt_id))
        ).mappings().one_or_none()
        if row is None:
            raise TheoryPlanConfirmationScopeNotFound
        if row["idempotency_key"] != idempotency_key:
            raise TheoryPlanConfirmationIdempotencyConflict
        return _receipt_record(row)

    def _source(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
    ) -> AgentRunRow:
        shown = receipt.evidence.presentation
        run = self._session.get(AgentRunRow, str(shown.source_run_id))
        if (
            run is None
            or run.user_id != str(scope.user_id)
            or run.conversation_id != str(scope.conversation_id)
            or run.turn_id != str(shown.source_turn_id)
            or run.status != "completed"
            or run.completed_at is None
            or run.cancel_requested
            or not isinstance(run.request_snapshot, dict)
            or not run.lease_token
        ):
            raise TheoryPlanConfirmationConflict
        return run

    def proposal_output(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
    ) -> dict[str, object]:
        source = self._source(scope, receipt)
        shown = receipt.evidence.presentation
        outputs = [
            output
            for event in (source.tool_summary or ())
            if isinstance(event, dict)
            and event.get("tool") == "propose_theory_plan"
            and event.get("phase") == "finished"
            and isinstance((output := event.get("output")), dict)
            and output.get("plan_id") == str(shown.proposal_id)
            and output.get("content_hash") == shown.proposal_hash
            and output.get("match_run_id") == str(shown.match_run_id)
        ]
        if len(outputs) != 1:
            raise TheoryPlanConfirmationConflict
        # These are content bytes; the receipt and completed presentation, not
        # this trace, supply authority.
        return outputs[0]

    def previous_application(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
    ) -> tuple[UUID, UUID] | None:
        run = self._source(scope, receipt)
        if _JOURNAL not in run.request_snapshot:
            return None
        try:
            journal = _AppliedReceipt.model_validate(run.request_snapshot[_JOURNAL])
        except ValidationError:
            raise TheoryPlanConfirmationConflict from None
        if (
            journal.receipt_id != receipt.receipt.receipt_id
            or journal.request_hash != receipt.request_hash
        ):
            raise TheoryPlanConfirmationConflict

        owner = self._session.get(AgentConversationRow, str(scope.conversation_id))
        task = self._session.get(ResearchTaskRow, str(scope.task_id))
        assistant = self._session.scalars(
            select(AgentMessageRow).where(
                AgentMessageRow.conversation_id == str(scope.conversation_id),
                AgentMessageRow.turn_id == run.turn_id,
                AgentMessageRow.role == "assistant",
            ).limit(2)
        ).all()
        # Replay can acknowledge only a previously committed result that is still
        # current and readable, even after an unrelated subsequent chat turn.
        if (
            owner is None
            or owner.user_id != str(scope.user_id)
            or owner.current_research_task_id != str(scope.task_id)
            or task is None
            or task.user_id != str(scope.user_id)
            or task.lifecycle_status == ProjectLifecycleStatus.ARCHIVED.value
            or task.current_theory_plan_id != str(journal.theory_plan_id)
            or not self._matches_eligible_version(scope, task, receipt.evidence)
            or len(assistant) != 1
            or self._visible_source_evidence(owner, assistant[0], run) != receipt.evidence
        ):
            raise TheoryPlanConfirmationConflict
        return journal.theory_plan_id, journal.decision_set_id

    def record_application(
        self, scope: TheoryPlanConfirmationScope, receipt: TheoryPlanReceiptRecord,
        *, theory_plan_id: UUID, decision_set_id: UUID,
    ) -> None:
        source = self._source(scope, receipt)
        # The canonical writer must have advanced the project to this exact plan
        # inside this transaction. A detached or pre-existing plan is not proof.
        if self._session.scalar(
            select(ResearchTaskRow.current_theory_plan_id).where(
                ResearchTaskRow.task_id == str(scope.task_id),
                ResearchTaskRow.user_id == str(scope.user_id),
            )
        ) != str(theory_plan_id):
            raise TheoryPlanConfirmationConflict
        journal = _AppliedReceipt(
            schema_version=1,
            receipt_id=receipt.receipt.receipt_id, request_hash=receipt.request_hash,
            theory_plan_id=theory_plan_id, decision_set_id=decision_set_id,
        )
        winner = self._session.execute(
            update(AgentRunRow)
            .where(
                AgentRunRow.run_id == source.run_id,
                AgentRunRow.user_id == str(scope.user_id),
                AgentRunRow.conversation_id == str(scope.conversation_id),
                AgentRunRow.turn_id == str(receipt.evidence.presentation.source_turn_id),
                AgentRunRow.status == "completed",
                AgentRunRow.lease_token == source.lease_token,
                func.json_type(AgentRunRow.request_snapshot, _JOURNAL_PATH).is_(None),
            )
            .values(request_snapshot=func.json_set(
                AgentRunRow.request_snapshot, _JOURNAL_PATH,
                func.json(json.dumps(journal.model_dump(mode="json"))),
            ))
            .execution_options(synchronize_session=False)
        ).rowcount
        if winner != 1:
            raise TheoryPlanConfirmationConflict
        self._session.expire(source, ["request_snapshot"])
