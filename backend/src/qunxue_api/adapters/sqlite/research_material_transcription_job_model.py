"""Durable jobs, their material owner slot, and bounded known-task read grants."""

import sqlalchemy as sa
from sqlalchemy import event

from qunxue_api.adapters.sqlite.base import Base

# The request owns scope and idempotency; its immutable parse ID also identifies the job.
# base_parse_id is a CAS snapshot, not a reference that should be cleared on parse removal.
research_material_transcription_jobs = sa.Table(
    "research_material_transcription_jobs",
    Base.metadata,
    sa.Column("parse_id", sa.String(36), nullable=False, primary_key=True),
    sa.Column("phase", sa.String(32), nullable=False),
    sa.Column("lease_generation", sa.Integer(), nullable=False),
    sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("available_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("base_parse_id", sa.String(36), nullable=True),
    sa.Column("provider_key", sa.String(128), nullable=False),
    sa.Column("provider_task_id", sa.String(256), nullable=True),
    sa.Column("cancel_requested_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("error_code", sa.String(128), nullable=True),
    sa.ForeignKeyConstraint(
        ["parse_id"],
        ["research_material_reparse_requests.parse_id"],
        name="fk_transcription_jobs_reparse_request",
        ondelete="CASCADE",
    ),
    sa.Index("ix_transcription_jobs_schedule", "phase", "available_at", "lease_expires_at"),
)

PRE_EFFECT_CANCELLATION_RELEASED = "cancelled_before_submit_released"

# The material key is the single authoritative ownership slot. No legacy rows
# acquire a slot merely because they appear PARSING. Any subsequent material
# state write (even with identical values) invalidates the snapshot.
research_material_transcription_slots = sa.Table(
    "research_material_transcription_slots",
    Base.metadata,
    sa.Column("material_id", sa.String(36), nullable=False, primary_key=True),
    sa.Column("parse_id", sa.String(36), nullable=False),
    sa.Column("prior_status", sa.String(32), nullable=False),
    sa.Column("prior_last_error_code", sa.String(128), nullable=True),
    sa.Column("prior_parse_version", sa.Integer(), nullable=True),
    sa.ForeignKeyConstraint(
        ["material_id"],
        ["research_materials.material_id"],
        name="fk_transcription_slots_material",
        ondelete="CASCADE",
    ),
    sa.ForeignKeyConstraint(
        ["parse_id"],
        ["research_material_transcription_jobs.parse_id"],
        name="fk_transcription_slots_job",
        ondelete="CASCADE",
    ),
    sa.UniqueConstraint("parse_id", name="uq_transcription_slots_job"),
    sa.CheckConstraint(
        "prior_status IN ('uploaded', 'ready', 'failed')",
        name="ck_transcription_slots_prior_status",
    ),
)

SLOT_INVALIDATION_SQL = """
        CREATE TRIGGER research_material_transcription_slot_invalidate
        AFTER UPDATE OF material_id, user_id, task_id, status, current_parse_id,
            current_parse_version, last_error_code, deleted_at ON research_materials
        BEGIN
            DELETE FROM research_material_transcription_slots WHERE material_id = OLD.material_id;
        END
        """.strip()
event.listen(
    research_material_transcription_slots,
    "after_create",
    sa.DDL(SLOT_INVALIDATION_SQL).execute_if(dialect="sqlite"),
)


# This is an automation hold, not provider expiry, failure, or resolved admission.
READ_BUDGET_SUSPENDED = "provider_read_suspended"

research_material_transcription_read_budgets = sa.Table(
    "research_material_transcription_read_budgets",
    Base.metadata,
    sa.Column("parse_id", sa.String(36), primary_key=True),
    sa.Column("provider_key", sa.String(128), nullable=False),
    sa.Column("provider_task_id", sa.String(256), nullable=False),
    sa.Column("bound_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("maximum_attempts", sa.Integer(), nullable=False),
    sa.Column("attempts_granted", sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(
        ["parse_id"],
        ["research_material_transcription_jobs.parse_id"],
        name="fk_transcription_read_budgets_job",
        ondelete="CASCADE",
    ),
    sa.UniqueConstraint(
        "provider_key", "provider_task_id", name="uq_transcription_read_receipt"
    ),
    sa.CheckConstraint(
        "typeof(maximum_attempts) = 'integer' AND maximum_attempts BETWEEN 1 AND 10000"
        " AND typeof(attempts_granted) = 'integer'"
        " AND attempts_granted BETWEEN 0 AND maximum_attempts"
        " AND deadline_at > bound_at",
        name="ck_transcription_read_budgets_bounds",
    ),
)
