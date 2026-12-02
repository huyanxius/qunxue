from datetime import datetime
from typing import Protocol, runtime_checkable
from uuid import UUID

from qunxue_api.modules.research_intake.domain import (
    ConfirmedPhenomenonSnapshot,
    DirectPhenomenonInput,
    MaterialIntakeRun,
    PhenomenonCandidate,
    PhenomenonCandidateDraft,
    PhenomenonEvidenceRefSnapshot,
    PhenomenonExample,
    PhenomenonModelSnapshot,
    PhenomenonProgress,
    PreparedPhenomenonCandidate,
    ResearchStartConfirmation,
    ResearchStartProposal,
    ResearchTask,
)


class PhenomenonCandidateBuilder(Protocol):
    """Consumer-owned model port; its output always remains a candidate."""

    def build(
        self,
        *,
        task_id: UUID,
        raw_input: str,
        research_intent: str | None,
        context: str | None,
    ) -> PhenomenonCandidateDraft: ...


@runtime_checkable
class ResearchTaskRepository(Protocol):
    """研究任务持久化端口；adapter 只能通过模块公共入口实现它。"""

    def get(self, task_id: UUID, user_id: UUID) -> ResearchTask | None: ...

    def list_for_user(self, user_id: UUID, *, limit: int) -> list[ResearchTask]: ...

    def delete(self, task_id: UUID, user_id: UUID) -> ResearchTask | None: ...

    def add_or_get_by_idempotency_key(self, task: ResearchTask) -> ResearchTask: ...

    def save_progress(self, task: ResearchTask) -> ResearchTask | None: ...


@runtime_checkable
class ResearchStartProposalRepository(Protocol):
    def assert_source_completed(self, proposal: ResearchStartProposal) -> None: ...

    def add_from_completed_run(self, proposal: ResearchStartProposal) -> ResearchStartProposal: ...

    def get(self, *, user_id: UUID, proposal_id: UUID) -> ResearchStartProposal | None: ...

    def latest_for_conversation(
        self, *, user_id: UUID, conversation_id: UUID
    ) -> ResearchStartProposal | None: ...

    def get_confirmation(
        self, *, user_id: UUID, idempotency_key: str
    ) -> ResearchStartConfirmation | None: ...

    def add_confirmation(
        self, confirmation: ResearchStartConfirmation
    ) -> ResearchStartConfirmation: ...

    def mark_confirmed(
        self,
        *,
        user_id: UUID,
        proposal_id: UUID,
        expected_version: int,
        task_id: UUID,
        request_hash: str,
        confirmed_at: datetime,
    ) -> ResearchStartProposal | None: ...


@runtime_checkable
class PhenomenonRepository(Protocol):
    def list_examples(self) -> list[PhenomenonExample]: ...

    def submit_material(
        self,
        *,
        run_id: UUID,
        task_id: UUID,
        idempotency_key: str,
        filename: str,
        media_type: str,
        processing_policy_version: str,
        candidates: tuple[PreparedPhenomenonCandidate, ...],
        model: PhenomenonModelSnapshot,
        now: datetime,
    ) -> MaterialIntakeRun: ...

    def get_material_run(
        self,
        run_id: UUID,
        user_id: UUID,
    ) -> MaterialIntakeRun | None: ...

    def submit_direct(
        self,
        *,
        task_id: UUID,
        phenomenon: str,
        research_intent: str | None,
        context: str | None,
        now: datetime,
        input_id: UUID,
    ) -> DirectPhenomenonInput: ...

    def input_for_task(self, task_id: UUID) -> DirectPhenomenonInput | None: ...

    def save_candidate(
        self,
        *,
        task_id: UUID,
        candidate_id: UUID,
        draft: PhenomenonCandidateDraft,
        evidence_refs: tuple[PhenomenonEvidenceRefSnapshot, ...],
        model: PhenomenonModelSnapshot,
        now: datetime,
    ) -> PhenomenonCandidate: ...

    def get_candidate(
        self, task_id: UUID, candidate_id: UUID, version: int | None = None
    ) -> PhenomenonCandidate | None: ...

    def update_candidate(
        self,
        *,
        task_id: UUID,
        candidate_id: UUID,
        expected_version: int,
        phenomenon: str,
        research_intent: str | None,
        context: str | None,
        now: datetime,
    ) -> PhenomenonCandidate | None: ...

    def confirm_candidate(
        self,
        *,
        task_id: UUID,
        candidate_id: UUID,
        expected_version: int,
        query_id: UUID,
        now: datetime,
    ) -> tuple[ConfirmedPhenomenonSnapshot, datetime] | None: ...

    def progress(self, task_id: UUID) -> PhenomenonProgress: ...

    def current_candidate_ids(self, task_ids: tuple[UUID, ...]) -> dict[UUID, UUID]: ...
