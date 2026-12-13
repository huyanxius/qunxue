"""Check a method draft's pinned personal evidence against live, owner-scoped sources."""

from collections.abc import Callable
from typing import Protocol
from uuid import UUID

from qunxue_api.modules.knowledge_catalog import SourceVerificationStatus
from qunxue_api.modules.research_analysis import ResearchAnalysisHandoff
from qunxue_api.modules.research_cycle import (
    CycleEvidence,
    ResearchCycleService,
    ResearchCycleSnapshot,
)
from qunxue_api.modules.research_framework import (
    ResearchDocumentEvidenceSourceKind,
    ResearchDocumentSnapshot,
)
from qunxue_api.modules.research_method import (
    MethodPlanContextItem,
    MethodPlanEvidenceRef,
    MethodPlanSnapshot,
)
from qunxue_api.modules.theory_matching import ConfirmedTheoryPlanSnapshot

_UNAVAILABLE = "方法计划引用的材料或分析依据已变化或不可用。请核对原文，更新研究依据后重新确认。"


class FormalAnalysisReader(Protocol):
    def __call__(self, *, user_id: UUID, task_id: UUID) -> ResearchAnalysisHandoff | None: ...


def analysis_context(cycle: ResearchCycleSnapshot) -> MethodPlanContextItem:
    facts = cycle.project_facts
    analysis_labels = {"codes": "已确认代码", "memos": "已确认备忘", "comparisons": "已确认比较"}
    analysis_lines = [f"{analysis_labels[key]}：{count}" for key, count in facts.analysis_counts]
    analysis_lines.extend(f"{item.kind.value}：{item.statement}" for item in cycle.evidence)
    analysis_refs = tuple(
        MethodPlanEvidenceRef(
            evidence_ref_id=item.evidence_ref_id,
            source_id=item.source_id,
            source_kind=item.source_kind,
            annotation_id=str(item.annotation_id),
            material_id=str(item.material_id),
            parse_id=str(item.parse_id),
            segment_id=item.segment_id,
            locator=item.locator,
        )
        for item in cycle.evidence
    )
    return MethodPlanContextItem(
        "confirmed_analysis", "已确认分析事实", "\n".join(analysis_lines), analysis_refs
    )


def require_method_sources(
    *,
    user_id: UUID,
    draft: MethodPlanSnapshot,
    framework: ResearchDocumentSnapshot,
    theory: ConfirmedTheoryPlanSnapshot,
    read_formal_analysis: FormalAnalysisReader | None,
    read_cycle_basis: Callable[[UUID, str], ResearchCycleSnapshot | None] | None,
) -> None:
    """Gate a fresh confirmation, never a historical read, export or completed receipt."""
    # The M4 projection of an analysis reference uses the old public-knowledge
    # shape. Resolve origin from the server's pinned theory, not the display tag.
    personal = [
        ref
        for section in framework.sections
        for ref in section.evidence_refs
        if ref.source_kind is ResearchDocumentEvidenceSourceKind.PERSONAL_MATERIAL
    ]
    private_theory = [
        (item, item.source)
        for item in theory.evidence_bundle.evidence_items
        if item.source and item.source.source_type == "personal_research_material"
    ]
    # Framework sections can have arbitrary keys. Only look for cycle facts
    # after the immutable section list and its theory-plan context item.
    cycle_items = draft.shared_context[len(framework.sections) + 1:]
    analysis = [item for item in cycle_items if item.key == "confirmed_analysis"]
    needs_cycle = any(item.evidence_refs for item in analysis)
    if not (personal or private_theory or needs_cycle):
        return
    if (
        read_formal_analysis is None
        or framework.task_id != draft.task_id
        or theory.task_id != draft.task_id
        or framework.document_id != draft.framework_id
        or theory.theory_plan_id != draft.theory_plan_id
    ):
        raise ValueError(_UNAVAILABLE)

    # This read checks live material availability, pinned parse, segment hash
    # and source text. It must not create or refresh a cycle snapshot.
    live = read_formal_analysis(user_id=user_id, task_id=draft.task_id)
    if (
        live is None
        or live.task_id != draft.task_id
        or live.schema_version != "research-analysis-v1"
    ):
        raise ValueError(_UNAVAILABLE)
    unavailable = set(live.unavailable_annotation_ids)
    anchors = {
        note.annotation_id: note
        for note in live.annotations
        if note.user_id == user_id
        and note.task_id == draft.task_id
        and note.source_available
        and note.annotation_id not in unavailable
    }
    for ref in personal:
        note = anchors.get(ref.annotation_id) if ref.annotation_id is not None else None
        if (
            note is None
            or ref.evidence_ref_id != f"analysis-annotation:{note.annotation_id}"
            or ref.source_id != f"material-segment:{note.segment_id}"
            or ref.material_id != note.material_id
            or ref.parse_id != note.parse_id
            or ref.segment_id != note.segment_id
            or ref.locator != note.locator.as_dict()
        ):
            raise ValueError(_UNAVAILABLE)

    available: dict[str, CycleEvidence] = {}
    for record in ResearchCycleService().analysis_evidence(live):
        if record.annotation_id not in anchors:
            continue
        available[record.evidence_ref_id] = record
        if record.source_kind == "case_comparison":
            # The comparison-only adapter predates cycle:case_comparison: IDs.
            available[f"analysis:{record.source_id}:{record.annotation_id}"] = record
    for item, source in private_theory:
        match = available.get(item.evidence_ref_id)
        if (
            match is None
            or item.verification_status is not SourceVerificationStatus.VERIFIED
            or source.verification_status is not SourceVerificationStatus.VERIFIED
            or source.source_id
            != f"research-material:{match.material_id}:{match.parse_id}:{match.segment_id}"
            or source.locator != match.locator
            or item.locator != match.locator
            or item.excerpt != match.quote
            or item.claim != match.statement
        ):
            raise ValueError(_UNAVAILABLE)

    if not needs_cycle:
        return
    basis = [item.content for item in cycle_items if item.key == "research_cycle_basis"]
    if read_cycle_basis is None or len(basis) != 1 or len(analysis) != 1:
        raise ValueError(_UNAVAILABLE)
    pinned = read_cycle_basis(draft.task_id, basis[0])
    if (
        pinned is None
        or pinned.task_id != draft.task_id
        or pinned.content_hash != basis[0]
        or pinned.schema_version != "research-cycle-v1"
        or pinned.theory_plan_id != draft.theory_plan_id
        or pinned.theory_plan_version != draft.theory_plan_version
        or analysis_context(pinned) != analysis[0]
        or any(available.get(ref.evidence_ref_id) != ref for ref in pinned.evidence)
    ):
        raise ValueError(_UNAVAILABLE)
