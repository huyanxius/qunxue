"""Durable, correlated owner-slot predicate for transcription operations."""

from sqlalchemy import and_, column, select, table
from sqlalchemy.sql.selectable import Exists

from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialReparseRequestRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    SLOT_INVALIDATION_SQL,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_jobs as jobs,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_slots as slots,
)
from qunxue_api.modules.research_materials import MaterialFormat, MaterialStatus

_MEDIA_FORMATS = tuple(kind.value for kind in MaterialFormat if kind.is_media)


def guard_installed() -> Exists:
    # Checking only the name would accept a no-op trigger. A missing guard
    # must prevent remote effects, not merely roll back a late local write.
    schema = table("sqlite_master", column("name"), column("type"), column("sql"))
    return (
        select(1)
        .select_from(schema)
        .where(
            schema.c.type == "trigger",
            schema.c.name == "research_material_transcription_slot_invalidate",
            schema.c.sql == SLOT_INVALIDATION_SQL,
        )
        .exists()
    )


def owned_transcription_slot() -> Exists:
    """Correlate the exact job, reserved material, live scope and base in the same SQL."""
    request = ResearchMaterialReparseRequestRow.__table__
    material = ResearchMaterialRow.__table__
    task = ResearchTaskRow.__table__
    return (
        select(1)
        .select_from(
            slots.join(
                request,
                and_(
                    request.c.parse_id == slots.c.parse_id,
                    request.c.material_id == slots.c.material_id,
                ),
            )
            .join(
                material,
                and_(
                    material.c.material_id == slots.c.material_id,
                    material.c.user_id == request.c.user_id,
                    material.c.task_id == request.c.task_id,
                ),
            )
            .join(
                task,
                and_(task.c.task_id == request.c.task_id, task.c.user_id == request.c.user_id),
            )
        )
        .where(
            guard_installed(),
            slots.c.parse_id == jobs.c.parse_id,
            material.c.status == MaterialStatus.PARSING.value,
            material.c.deleted_at.is_(None),
            material.c.material_format.in_(_MEDIA_FORMATS),
            material.c.current_parse_id.is_not_distinct_from(jobs.c.base_parse_id),
            material.c.current_parse_version.is_not_distinct_from(slots.c.prior_parse_version),
        )
        .correlate(jobs)
        .exists()
    )
