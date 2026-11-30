"""Typed composition seams for application resources."""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from qunxue_api.adapters.theory_evidence import CatalogTheoryEvidenceSource, TheoryProfileRetriever
from qunxue_api.modules.knowledge_catalog import KnowledgeCatalog
from qunxue_api.modules.research_cycle import CycleEvidence
from qunxue_api.modules.theory_matching import TheoryEvidenceSource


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
