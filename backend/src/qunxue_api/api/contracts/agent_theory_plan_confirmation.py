from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from qunxue_api.api.contracts.agent import AgentTheoryPlanPresentationResponse
from qunxue_api.modules.agent_conversation import AgentTheoryPlanPresentation


class AgentTheoryPlanConfirmationCapabilityResponse(BaseModel):
    enabled: bool
    apply_enabled: Literal[True] | None = None


class AgentTheoryPlanConfirmationShownVersion(AgentTheoryPlanPresentationResponse):
    model_config = ConfigDict(extra="forbid", from_attributes=False, frozen=True)

    match_snapshot_version: int = Field(ge=1, strict=True)
    knowledge_release_id: str = Field(min_length=1, max_length=128)

    def to_domain(self) -> AgentTheoryPlanPresentation:
        return AgentTheoryPlanPresentation(
            proposal_id=self.proposal_id,
            proposal_hash=self.proposal_hash,
            source_run_id=self.source_run_id,
            source_turn_id=self.source_turn_id,
            match_run_id=self.match_run_id,
            match_snapshot_version=self.match_snapshot_version,
            knowledge_release_id=self.knowledge_release_id,
        )


class IssueAgentTheoryPlanConfirmationReceiptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: UUID
    message: Literal["确认"]
    shown: AgentTheoryPlanConfirmationShownVersion


class RevokeAgentTheoryPlanConfirmationReceiptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: UUID


class ApplyAgentTheoryPlanConfirmationReceiptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: UUID


class AgentAppliedTheoryPlanReceiptResponse(BaseModel):
    receipt_id: UUID
    theory_plan_id: UUID


class AgentTheoryPlanConfirmationReceiptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    receipt_id: UUID
    confirmed_at: datetime
    revoked_at: datetime | None
