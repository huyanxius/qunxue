from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from qunxue_api.application.research_batch_coding import ResearchBatchCodingApplication
from qunxue_api.modules.research_analysis import ResearchAnalysisService
from qunxue_api.modules.research_materials import (
    MaterialBlock,
    MaterialKind,
    MaterialLocator,
    MaterialParseVersion,
    MaterialStatus,
    ResearchMaterial,
)


class Tasks:
    def __init__(self, user_id, task_id):
        self.user_id, self.task_id = user_id, task_id

    def get(self, task_id, user_id):
        return object() if (task_id, user_id) == (self.task_id, self.user_id) else None


class Materials:
    def __init__(self, material, blocks):
        self.material, self.blocks = material, blocks

    def get(self, material_id, *, user_id, task_id, include_deleted=False):
        return (
            self.material
            if (material_id, user_id, task_id)
            == (self.material.material_id, self.material.user_id, self.material.task_id)
            else None
        )

    def get_parse(self, material_id, parse_id, *, user_id, task_id):
        material = self.get(material_id, user_id=user_id, task_id=task_id)
        if material is None or material.current_parse_id != parse_id:
            return None
        return MaterialParseVersion.create(
            material_id=material_id,
            parse_id=parse_id,
            version=1,
            parser_name="test",
            parser_version="1",
            schema_version="1",
            full_text="\n".join(block.text for block in self.blocks),
            structured_document=None,
            blocks=self.blocks,
            now=datetime.now(UTC),
        )

    def get_segment(self, material_id, parse_id, segment_id, *, user_id, task_id):
        return next(
            (
                block
                for block in self.blocks
                if block.segment_id == segment_id and block.parse_id == parse_id
            ),
            None,
        )


class InMemoryBatches:
    def __init__(self):
        self._values = {}

    def add(self, value):
        self._values[value.run_id] = value
        return value

    save = add

    def get(self, run_id, *, user_id, task_id):
        row = self._values.get(run_id)
        return row if row and (row.user_id, row.task_id) == (user_id, task_id) else None

    def get_by_idempotency(self, *, user_id, task_id, material_id, idempotency_key):
        key = user_id, task_id, material_id, idempotency_key
        return next(
            (
                row
                for row in self._values.values()
                if (row.user_id, row.task_id, row.material_id, row.idempotency_key) == key
            ),
            None,
        )


def _application(user_id, task_id, material, blocks):
    analysis = ResearchAnalysisService.in_memory()
    app = ResearchBatchCodingApplication(
        analysis=analysis,
        materials=Materials(material, blocks),
        research_tasks=Tasks(user_id, task_id),
        batches=InMemoryBatches(),
    )
    return app, analysis


def context():
    user_id, task_id, material_id, parse_id = (uuid4() for _ in range(4))
    now = datetime.now(UTC)
    material = ResearchMaterial.create(
        material_id=material_id,
        user_id=user_id,
        task_id=task_id,
        idempotency_key="upload",
        original_filename="访谈.txt",
        media_type="text/plain",
        content="访谈".encode(),
        material_kind=MaterialKind.INTERVIEW_TRANSCRIPT,
        now=now,
    )
    blocks = tuple(
        MaterialBlock.create(
            material_id=material_id,
            parse_id=parse_id,
            ordinal=index,
            kind="paragraph",
            text=text,
            locator=MaterialLocator(paragraph=index + 1, char_start=0, char_end=len(text)),
        )
        for index, text in enumerate(
            ("照护责任由姐姐承担。", "弟弟提供经济支持。", "两人都感到疲惫。")
        )
    )
    return (
        user_id,
        task_id,
        replace(
            material,
            status=MaterialStatus.READY,
            current_parse_id=parse_id,
            current_parse_version=1,
        ),
        blocks,
    )


def test_batch_coding_walks_every_segment_and_stays_candidate():
    user_id, task_id, material, blocks = context()
    app, analysis = _application(user_id, task_id, material, blocks)

    run = app.start(
        user_id=user_id,
        task_id=task_id,
        material_id=material.material_id,
        idempotency_key="batch-1",
    )

    assert run.status.value == "completed"
    assert run.total_segments == 3
    assert run.processed_segments == 3
    assert len(run.annotation_ids) == 3
    assert len(run.code_ids) == 3
    snapshot = analysis.snapshot(user_id=user_id, task_id=task_id)
    assert len(snapshot["annotations"]) == 3
    assert all(code.status.value == "candidate" for code in snapshot["codes"])


def test_batch_start_is_idempotent_for_same_material_version():
    user_id, task_id, material, blocks = context()
    app, _ = _application(user_id, task_id, material, blocks)

    first = app.start(
        user_id=user_id, task_id=task_id, material_id=material.material_id, idempotency_key="same"
    )
    second = app.start(
        user_id=user_id, task_id=task_id, material_id=material.material_id, idempotency_key="same"
    )

    assert second.run_id == first.run_id
    assert second.annotation_ids == first.annotation_ids


def test_batch_rejects_material_without_current_parse():
    user_id, task_id, material, _ = context()
    material = replace(material, current_parse_id=None)
    app, _ = _application(user_id, task_id, material, ())

    with pytest.raises(ValueError, match="parse"):
        app.start(
            user_id=user_id,
            task_id=task_id,
            material_id=material.material_id,
            idempotency_key="no-parse",
        )
