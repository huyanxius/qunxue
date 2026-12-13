"""Add an empty sidecar for future automatic transcription jobs."""

import sqlalchemy as sa
from alembic import op

revision = "20261213_0465"
down_revision = "20261129_0464"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "research_material_transcription_jobs",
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
    )
    op.create_index(
        "ix_transcription_jobs_schedule",
        "research_material_transcription_jobs",
        ["phase", "available_at", "lease_expires_at"],
        unique=False,
    )


def downgrade() -> None:
    raise RuntimeError("use the older application with the expanded schema; do not drop jobs")
