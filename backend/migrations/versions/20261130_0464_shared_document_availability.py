"""Keep per-collection document availability and transition events."""

import sqlalchemy as sa
from alembic import op

revision = "20261130_0464"
down_revision = "20261002_0463"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("shared_knowledge_documents", sa.Column(
        "enabled", sa.Boolean(), nullable=False, server_default=sa.true(),
    ))
    op.create_table(
        "shared_document_availability_events",
        sa.Column("event_id", sa.String(36), primary_key=True),
        sa.Column("knowledge_base_id", sa.String(36), nullable=False, index=True),
        sa.Column("document_id", sa.String(36), nullable=False, index=True),
        sa.Column("actor_user_id", sa.String(36), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    # Removing availability would silently re-enable stopped documents for old
    # code and discard audit evidence. Require an explicit data recovery plan.
    connection = op.get_bind()
    if connection.scalar(sa.text(
        "SELECT count(*) FROM shared_knowledge_documents WHERE enabled = 0"
    )) or connection.scalar(sa.text("SELECT count(*) FROM shared_document_availability_events")):
        raise RuntimeError("Availability data exists; downgrade requires explicit recovery")
    op.drop_table("shared_document_availability_events")
    op.drop_column("shared_knowledge_documents", "enabled")
