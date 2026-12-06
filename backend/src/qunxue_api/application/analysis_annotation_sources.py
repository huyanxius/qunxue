"""Resolve the live source projection without changing stored analysis history."""

from uuid import UUID

from qunxue_api.modules.research_analysis import AnalysisAnnotation
from qunxue_api.modules.research_materials import (
    MaterialAnchorKey,
    MaterialAnchorSource,
    MaterialParseVersion,
    MaterialStatus,
    ResearchMaterial,
)


def annotation_anchor(annotation: AnalysisAnnotation) -> MaterialAnchorKey:
    return (annotation.material_id, annotation.parse_id, annotation.segment_id)


def annotation_source_matches(
    annotation: AnalysisAnnotation, source: MaterialAnchorSource | None
) -> bool:
    return (
        source is not None
        and source.material_status is MaterialStatus.READY
        and source.segment_content_hash == annotation.segment_content_hash
        and source.segment_text is not None
        and source.segment_text[annotation.quote_start : annotation.quote_end] == annotation.quote
    )


def project_annotation_source(
    annotation: AnalysisAnnotation, source: MaterialAnchorSource | None
) -> AnalysisAnnotation:
    if source is None or source.material_status in (None, MaterialStatus.DELETED):
        return annotation.source_tombstone(reason="source_deleted")
    if annotation_source_matches(annotation, source):
        return annotation
    return annotation.source_tombstone(reason="source_unavailable")


def archive_anchor_sources(
    *,
    user_id: UUID,
    task_id: UUID,
    annotations: tuple[AnalysisAnnotation, ...],
    materials: tuple[ResearchMaterial, ...],
    parses: tuple[MaterialParseVersion, ...],
) -> dict[MaterialAnchorKey, MaterialAnchorSource]:
    """Resolve only requested anchors from the archive's already loaded snapshot."""

    material_statuses = {
        material.material_id: material.status
        for material in materials
        if material.user_id == user_id and material.task_id == task_id
    }
    keys = {
        annotation_anchor(annotation)
        for annotation in annotations
        if annotation.user_id == user_id and annotation.task_id == task_id
    }
    sources: dict[MaterialAnchorKey, MaterialAnchorSource] = {}
    requested_by_parse: dict[tuple[UUID, UUID], set[str]] = {}
    for material_id, parse_id, segment_id in keys:
        status = material_statuses.get(material_id)
        sources[(material_id, parse_id, segment_id)] = MaterialAnchorSource(status, None, None)
        if status is MaterialStatus.READY:
            requested_by_parse.setdefault((material_id, parse_id), set()).add(segment_id)

    # Use the pinned immutable parse; a newer successful parse does not invalidate it.
    for parsed in parses:
        requested = requested_by_parse.get((parsed.material_id, parsed.parse_id))
        if requested is None:
            continue
        for block in parsed.blocks:
            if (
                block.segment_id in requested
                and block.material_id == parsed.material_id
                and block.parse_id == parsed.parse_id
            ):
                sources[(block.material_id, block.parse_id, block.segment_id)] = (
                    MaterialAnchorSource(MaterialStatus.READY, block.content_hash, block.text)
                )
    return sources
