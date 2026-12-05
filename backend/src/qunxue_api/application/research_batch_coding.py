"""Full-material coding orchestration over the existing material and analysis boundaries."""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import UTC, datetime
from functools import cached_property
from typing import Protocol
from uuid import UUID

from qunxue_api.application.research_analysis import (
    AnalysisMaterialReader,
    ResearchAnalysisApplication,
)
from qunxue_api.modules.research_analysis import (
    AnalysisAnnotation,
    AnalysisAnnotationKind,
    AnalysisCode,
    BatchCodingRepository,
    BatchCodingRun,
    BatchCodingStatus,
    ResearchAnalysisIdempotencyConflict,
    ResearchAnalysisService,
)
from qunxue_api.modules.research_intake import ResearchTaskRepository
from qunxue_api.modules.research_materials import (
    MaterialBlock,
    MaterialParseVersion,
    MaterialStatus,
    ResearchMaterial,
)


class BatchMaterialReader(AnalysisMaterialReader, Protocol):
    def get_parse(
        self, material_id: UUID, parse_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> MaterialParseVersion | None: ...


class ResearchBatchCodingApplication:
    def __init__(
        self,
        *,
        analysis: ResearchAnalysisService,
        materials: BatchMaterialReader,
        research_tasks: ResearchTaskRepository,
        batches: BatchCodingRepository,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        if batches is None:
            raise TypeError("batch coding requires an explicit batch repository")
        self._analysis_service = analysis
        self._materials = materials
        self._research_tasks = research_tasks
        self._batches = batches
        self._clock = clock or (lambda: datetime.now(UTC))

    @cached_property
    def _analysis(self) -> ResearchAnalysisApplication:
        # Gates and writes use the usual analysis application, but only the
        # outer batch request may commit the shared transaction.
        return ResearchAnalysisApplication(
            analysis=self._analysis_service,
            materials=self._materials,
            research_tasks=self._research_tasks,
            clock=self._clock,
        )

    def start(
        self, *, user_id: UUID, task_id: UUID, material_id: UUID, idempotency_key: str
    ) -> BatchCodingRun:
        self._require_task(user_id, task_id)
        existing = self._batches.get_by_idempotency(
            user_id=user_id,
            task_id=task_id,
            material_id=material_id,
            idempotency_key=idempotency_key,
        )
        if existing is not None:
            if existing.status is BatchCodingStatus.FAILED:
                existing = self._batches.save(existing.retry(now=self._clock()))
            if existing.status is BatchCodingStatus.COMPLETED:
                return existing
            return self._process(existing)
        material = self._materials.get(material_id, user_id=user_id, task_id=task_id)
        if material is None or material.status is not MaterialStatus.READY:
            raise LookupError(material_id)
        if material.current_parse_id is None or material.current_parse_version is None:
            raise ValueError("material has no ready parse")
        segments = self._segments(material, user_id=user_id, task_id=task_id)
        run = BatchCodingRun.queued(
            user_id=user_id,
            task_id=task_id,
            material_id=material_id,
            parse_id=material.current_parse_id,
            parse_version=material.current_parse_version,
            idempotency_key=idempotency_key,
            total_segments=len(segments),
            now=self._clock(),
        )
        claimed = self._batches.add(run)
        if claimed.run_id != run.run_id or claimed.status is not BatchCodingStatus.QUEUED:
            # The request that claimed this intent already recorded its result.
            # Return that receipt, even if failed, without starting a second attempt.
            return claimed
        return self._process(claimed, segments=segments)

    def retry(self, *, user_id: UUID, task_id: UUID, run_id: UUID) -> BatchCodingRun:
        self._require_task(user_id, task_id)
        run = self._batches.get(run_id, user_id=user_id, task_id=task_id)
        if run is None:
            raise LookupError(run_id)
        return self._process(self._batches.save(run.retry(now=self._clock())))

    def get(self, *, user_id: UUID, task_id: UUID, run_id: UUID) -> BatchCodingRun:
        self._require_task(user_id, task_id)
        value = self._batches.get(run_id, user_id=user_id, task_id=task_id)
        if value is None:
            raise LookupError(run_id)
        return value

    def _process(
        self, run: BatchCodingRun, *, segments: tuple[MaterialBlock, ...] | None = None
    ) -> BatchCodingRun:
        try:
            run = self._batches.save(run.processing(now=self._clock()))
            if segments is None:
                material = self._materials.get(
                    run.material_id, user_id=run.user_id, task_id=run.task_id
                )
                if material is None:
                    raise LookupError(run.material_id)
                segments = self._segments(
                    material, user_id=run.user_id, task_id=run.task_id, parse_id=run.parse_id
                )
            if len(segments) != run.total_segments:
                raise ValueError("batch parse no longer matches the saved segment count")
            labels = tuple(_open_label(block.text) for block in segments)
            final_position = {label: index for index, label in enumerate(labels)}
            checkpoint = run.processed_segments
            closed_labels = sum(position < checkpoint for position in final_position.values())
            if len(run.code_ids) != closed_labels:
                # An old partial run may already have put an incomplete candidate
                # under this label's immutable write receipt. Retrying must not
                # overwrite it or create a second candidate under a different key.
                raise ResearchAnalysisIdempotencyConflict("batch has a partial legacy candidate")

            by_label: dict[str, list[UUID]] = {}
            for label, annotation_id in zip(labels[:checkpoint], run.annotation_ids, strict=True):
                by_label.setdefault(label, []).append(annotation_id)

            for index in range(checkpoint, len(segments)):
                block, label = segments[index], labels[index]
                low_confidence = len(block.text.strip()) < 24
                annotation = self._create_annotation(run, block, low_confidence)
                members = by_label.setdefault(label, [])
                members.append(annotation.annotation_id)
                # Only a complete group may claim the stable per-label write key.
                code_id = None
                if index == final_position[label]:
                    code_id = self._propose_code(run, label, members).code_id
                run = self._batches.save(
                    run.progress(
                        processed_segments=index + 1,
                        annotation_id=annotation.annotation_id,
                        code_id=code_id,
                        low_confidence=low_confidence,
                        segment_id=block.segment_id,
                        now=self._clock(),
                    )
                )
            return self._batches.save(run.complete(now=self._clock()))
        except Exception as error:
            return self._batches.save(run.fail(error_code=type(error).__name__, now=self._clock()))

    def _create_annotation(
        self, run: BatchCodingRun, block: MaterialBlock, low_confidence: bool
    ) -> AnalysisAnnotation:
        return self._analysis.create_annotation(
            user_id=run.user_id,
            task_id=run.task_id,
            idempotency_key=f"batch-annotation:{run.run_id}:{block.segment_id}",
            material_id=run.material_id,
            parse_id=run.parse_id,
            segment_id=block.segment_id,
            quote_start=0,
            quote_end=len(block.text),
            annotation_kind=AnalysisAnnotationKind.DESCRIPTIVE,
            note=(
                "批量编码候选；低确定性片段，需用户复核。"
                if low_confidence
                else "批量编码候选；请在原文中复核。"
            ),
        )

    def _propose_code(
        self, run: BatchCodingRun, label: str, annotation_ids: list[UUID]
    ) -> AnalysisCode:
        return self._analysis.propose_code_from_agent(
            user_id=run.user_id,
            task_id=run.task_id,
            label=label,
            definition=f"由整份材料批量遍历得到的开放编码候选：{label}",
            annotation_ids=tuple(annotation_ids),
            rationale="第一阶段逐段开放编码；第二阶段按相同候选标签合并原文证据。",
            conversation_id=run.run_id,
            agent_run_id=run.run_id,
            agent_turn_id=run.run_id,
            tool_call_id=f"batch-code:{run.run_id}:{label}",
        )

    def _require_task(self, user_id: UUID, task_id: UUID) -> None:
        if self._research_tasks.get(task_id, user_id) is None:
            raise LookupError("Research task not found")

    def _segments(
        self,
        material: ResearchMaterial,
        *,
        user_id: UUID,
        task_id: UUID,
        parse_id: UUID | None = None,
    ) -> tuple[MaterialBlock, ...]:
        resolved_parse_id = parse_id or material.current_parse_id
        if resolved_parse_id is None:
            raise LookupError(resolved_parse_id)
        parsed = self._materials.get_parse(
            material.material_id, resolved_parse_id, user_id=user_id, task_id=task_id
        )
        if parsed is None:
            raise LookupError(resolved_parse_id)
        return parsed.blocks


def _open_label(text: str) -> str:
    normalized = re.sub(r"\s+", " ", text.strip())
    normalized = re.sub(r"[。！？；;,.，、]+$", "", normalized)
    return normalized[:48] or "未命名开放编码"
