"""Resolve classroom inputs against the submitting owner's current permissions."""

from collections.abc import Mapping, Sequence
from typing import Protocol
from uuid import UUID

from qunxue_api.modules.research_materials import MaterialParseVersion, ResearchMaterial
from qunxue_api.modules.teaching_assistant import TeachingError


class TeachingMaterialReader(Protocol):
    def get_owned(self, material_id: UUID, *, user_id: UUID) -> ResearchMaterial | None: ...

    def is_external_model_processable(
        self, material_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> bool: ...

    def get_parse(
        self, material_id: UUID, parse_id: UUID, *, user_id: UUID, task_id: UUID
    ) -> MaterialParseVersion | None: ...


class TeachingSources:
    def __init__(self, materials: TeachingMaterialReader) -> None:
        self._materials = materials

    def __call__(
        self, owner: UUID, ids: Sequence[str], parse_ids: Mapping[str, str]
    ) -> list[dict[str, object]]:
        items: list[dict[str, object]] = []
        for material_id in ids:
            material = self._materials.get_owned(UUID(material_id), user_id=owner)
            if material is None:
                raise TeachingError("提交材料不存在或已删除。", 404)
            if material.current_parse_id is None:
                raise TeachingError("所选材料尚未解析完成。", 409)
            if not self._materials.is_external_model_processable(
                material.material_id, user_id=owner, task_id=material.task_id
            ):
                raise TeachingError("此资料未授权用于模型分析。", 403)

            # A saved parse pins the text, not permission to keep using it.
            parse_id = (
                UUID(parse_ids[material_id])
                if material_id in parse_ids
                else material.current_parse_id
            )
            parsed = self._materials.get_parse(
                material.material_id, parse_id, user_id=owner, task_id=material.task_id
            )
            if parsed is None:
                raise TeachingError("材料解析版本不可用。", 409)
            items.append(
                {
                    "material_id": str(material.material_id),
                    "document_id": None,
                    "title": material.original_filename,
                    "parse_id": str(parse_id),
                    "segments": [
                        {"segment_id": b.segment_id, "text": b.text} for b in parsed.blocks
                    ],
                }
            )
        return items
