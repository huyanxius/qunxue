"""Require an owned material and a bounded read ledger before worker activation.

Maintenance-only expansion. Slot invalidation must cover old binaries too, including
same-clock writes returning a material to the same visible state. Do not drop the
trigger to make this pass the automated additive-only receiver.
"""

import sqlalchemy as sa
from alembic import op

revision = "20261213_0466"
down_revision = "20261213_0465"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "research_material_transcription_slots",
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
    op.execute("""
        CREATE TRIGGER research_material_transcription_slot_invalidate
        AFTER UPDATE OF material_id, user_id, task_id, status, current_parse_id,
            current_parse_version, last_error_code, deleted_at ON research_materials
        BEGIN
            DELETE FROM research_material_transcription_slots WHERE material_id = OLD.material_id;
        END
        """)
    op.create_table(
        "research_material_transcription_read_budgets",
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


def downgrade() -> None:
    raise RuntimeError("stop admission and drain workers; keep the expanded schema")
