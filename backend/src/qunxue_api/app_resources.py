"""Typed composition seams for application resources."""

from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from functools import cached_property
from typing import Protocol, TypedDict
from uuid import UUID

from sqlalchemy.orm import Session

from qunxue_api.adapters.frontier_embedding import (
    FrontierEmbeddingConfig,
    FrontierEmbeddingProvider,
    FrontierVectorIndex,
)
from qunxue_api.adapters.model import ModelGateway
from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.adapters.sqlite.frontier_repository import SqliteFrontierStore
from qunxue_api.adapters.sqlite.phenomenon_repository import SqlitePhenomenonRepository
from qunxue_api.adapters.sqlite.research_analysis_repository import SqliteResearchAnalysisRepository
from qunxue_api.adapters.sqlite.research_document_proposal import (
    SqliteResearchDocumentProposalRepository,
)
from qunxue_api.adapters.sqlite.research_material_repository import SqliteResearchMaterialRepository
from qunxue_api.adapters.sqlite.research_method_repository import SqliteMethodPlanRepository
from qunxue_api.adapters.sqlite.research_start_proposal import SqliteResearchStartProposalRepository
from qunxue_api.adapters.sqlite.research_task_repository import SqliteResearchTaskRepository
from qunxue_api.adapters.sqlite.theory_matching import (
    SqliteMatchingRequestRepository,
    SqliteMatchRunRepository,
)
from qunxue_api.adapters.theory_evidence import (
    CatalogTheoryEvidenceSource,
    TheoryModelContext,
    TheoryProfileRetriever,
)
from qunxue_api.modules.frontier_knowledge import FrontierService
from qunxue_api.modules.knowledge_catalog import KnowledgeCatalog
from qunxue_api.modules.research_analysis import ResearchAnalysisHandoff, ResearchAnalysisService
from qunxue_api.modules.research_cycle import CycleEvidence
from qunxue_api.modules.research_framework import ResearchDocumentProposalSnapshot
from qunxue_api.modules.research_intake import PhenomenonService, ResearchTaskService
from qunxue_api.modules.research_method import MethodPlanService, MethodPlanSnapshot
from qunxue_api.modules.theory_matching import (
    ConfirmedTheoryPlanSnapshot,
    MatchRunSnapshot,
    TheoryEvidenceSource,
    TheoryMatchingService,
)


class ConfirmedAnalysisEvidenceReader(Protocol):
    def __call__(self, *, user_id: UUID, task_id: UUID) -> tuple[CycleEvidence, ...]: ...


class TheoryEvidenceSourceFactory(Protocol):
    def __call__(
        self,
        *,
        catalog: KnowledgeCatalog,
        retriever: TheoryProfileRetriever | None,
        read_confirmed_analysis: ConfirmedAnalysisEvidenceReader,
    ) -> TheoryEvidenceSource: ...


@dataclass(frozen=True, slots=True)
class AppResources:
    theory_evidence_source_factory: TheoryEvidenceSourceFactory


def build_theory_evidence_source(
    *,
    catalog: KnowledgeCatalog,
    retriever: TheoryProfileRetriever | None,
    read_confirmed_analysis: ConfirmedAnalysisEvidenceReader,
) -> TheoryEvidenceSource:
    return CatalogTheoryEvidenceSource(
        catalog,
        retriever=retriever,
        get_confirmed_analysis_evidence=read_confirmed_analysis,
    )


class ResearchDocumentWiring(TypedDict):
    """Required production wiring apart from the request-owned document and write ledger."""

    research_tasks: SqliteResearchTaskRepository
    get_theory_plan: Callable[[UUID], ConfirmedTheoryPlanSnapshot | None]
    get_match_run: Callable[[UUID], MatchRunSnapshot | None]
    list_proposals_for_task: Callable[[UUID], tuple[ResearchDocumentProposalSnapshot, ...]]
    list_actionable_proposals_for_task: Callable[
        [UUID], tuple[ResearchDocumentProposalSnapshot, ...]
    ]
    owns_match_run: Callable[..., bool]
    formal_analysis_handoff: Callable[..., ResearchAnalysisHandoff]
    get_method_plan: Callable[[UUID], MethodPlanSnapshot | None]
    invalidate_method_plan: Callable[[UUID, str], None]


def build_research_document_wiring(
    *,
    task_repository: SqliteResearchTaskRepository,
    match_runs: SqliteMatchRunRepository,
    matching_requests: SqliteMatchingRequestRepository,
    proposals: SqliteResearchDocumentProposalRepository,
    read_formal_analysis: Callable[..., ResearchAnalysisHandoff],
    method_plans: SqliteMethodPlanRepository,
    method_plan_service: MethodPlanService,
) -> ResearchDocumentWiring:
    """Bind only existing request-local resources; the caller owns the transaction."""

    def invalidate_method_plan(task_id: UUID, reason: str) -> None:
        method_plan_service.mark_stale_for_task(task_id=task_id, reason=reason)

    return ResearchDocumentWiring(
        research_tasks=task_repository,
        get_theory_plan=match_runs.get_confirmed_plan,
        get_match_run=match_runs.get,
        list_proposals_for_task=proposals.list_for_task,
        list_actionable_proposals_for_task=proposals.list_actionable_for_task,
        owns_match_run=matching_requests.owns,
        formal_analysis_handoff=read_formal_analysis,
        get_method_plan=method_plans.latest_for_task,
        invalidate_method_plan=invalidate_method_plan,
    )


class OwnedMaterialsCheck(Protocol):
    def __call__(self, *, user_id: UUID) -> bool: ...


def bind_theory_model_context(
    *,
    has_owned_materials: OwnedMaterialsCheck,
    read_confirmed_analysis: ConfirmedAnalysisEvidenceReader,
) -> TheoryModelContext:
    """Share read-only matching authority without constructing a writer."""
    return TheoryModelContext(
        has_owned_materials=has_owned_materials,
        get_analysis_evidence=read_confirmed_analysis,
    )


class TheoryMatchingWiring(TypedDict):
    """Mandatory request-local product wiring, not the caller's transaction policy."""

    catalog: KnowledgeCatalog
    matching: TheoryMatchingService
    matching_requests: SqliteMatchingRequestRepository
    research_tasks: SqliteResearchTaskRepository
    model_material_access_scope: Callable[[], AbstractContextManager[None]]
    invalidate_method_plan: Callable[[UUID, str], None]


def build_theory_matching_wiring(
    *,
    catalog: KnowledgeCatalog,
    model_gateway: ModelGateway,
    evidence_source: TheoryEvidenceSource,
    model_context: TheoryModelContext,
    match_runs: SqliteMatchRunRepository,
    matching_requests: SqliteMatchingRequestRepository,
    task_repository: SqliteResearchTaskRepository,
    method_plan_service: MethodPlanService,
    contract_version: str,
    material_access_scope: Callable[[], AbstractContextManager[None]],
) -> TheoryMatchingWiring:
    descriptor = model_gateway.descriptor

    def invalidate_method_plan(task_id: UUID, reason: str) -> None:
        method_plan_service.mark_stale_for_task(task_id=task_id, reason=reason)

    return TheoryMatchingWiring(
        catalog=catalog,
        matching=TheoryMatchingService(
            evidence_source=evidence_source,
            judge=model_gateway,
            repository=match_runs,
            provider=descriptor.provider,
            model_version=descriptor.model_version,
            capability=descriptor.capability_tier,
            contract_version=contract_version,
            allows_model_phenomenon=model_context.allows_phenomenon,
            saved_model_evidence=model_context.saved_evidence,
        ),
        matching_requests=matching_requests,
        research_tasks=task_repository,
        model_material_access_scope=material_access_scope,
        invalidate_method_plan=invalidate_method_plan,
    )


@dataclass(frozen=True, slots=True)
class FrontierResources:
    """Public queries and worker topics stay lexical, even when vectors are enabled."""

    store: SqliteFrontierStore
    public: FrontierService
    vector_index: FrontierVectorIndex

    def agent_service(self) -> FrontierService:
        """Only the authenticated Agent receives a query-capable vector retriever."""
        return FrontierService(self.store, self.vector_index)


def build_frontier_resources(
    *, store: SqliteFrontierStore, embedding: FrontierEmbeddingConfig
) -> FrontierResources:
    return FrontierResources(
        store=store,
        public=FrontierService(store),
        vector_index=FrontierVectorIndex(store, FrontierEmbeddingProvider(embedding)),
    )


class ResearchIntakeResources:
    """Lazily bind all intake collaborators to one caller-owned database session."""

    def __init__(self, session: Session) -> None:
        self._session = session

    @cached_property
    def task_repository(self) -> SqliteResearchTaskRepository:
        return SqliteResearchTaskRepository(self._session)

    @cached_property
    def tasks(self) -> ResearchTaskService:
        return ResearchTaskService(self.task_repository)

    @cached_property
    def phenomena(self) -> PhenomenonService:
        return PhenomenonService(SqlitePhenomenonRepository(self._session), self.task_repository)

    @cached_property
    def conversations(self) -> SqliteConversationRepository:
        return SqliteConversationRepository(self._session)

    @cached_property
    def proposals(self) -> SqliteResearchStartProposalRepository:
        return SqliteResearchStartProposalRepository(self._session)


class ResearchBatchCodingResources:
    """Bind batch and analysis writes to the same caller-owned session."""

    def __init__(self, session: Session) -> None:
        self.materials = SqliteResearchMaterialRepository(session)
        self.research_tasks = SqliteResearchTaskRepository(session)
        self.batches = SqliteResearchAnalysisRepository(session)
        self.analysis = ResearchAnalysisService(self.batches)
