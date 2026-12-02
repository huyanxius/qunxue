"""Inert metadata; no reading, writing, or authorization is activated here."""

import sqlalchemy as sa

from qunxue_api.adapters.sqlite.base import Base

# Source run/turn are provenance identifiers, not lifecycle dependencies.
agent_theory_plan_confirmation_receipts = sa.Table(
    "agent_theory_plan_confirmation_receipts",
    Base.metadata,
    sa.Column("receipt_id", sa.String(36), nullable=False, primary_key=True),
    sa.Column("user_id", sa.String(36), nullable=False),
    sa.Column("conversation_id", sa.String(36), nullable=False),
    sa.Column("task_id", sa.String(36), nullable=False),
    sa.Column("proposal_id", sa.String(36), nullable=False),
    sa.Column("proposal_hash", sa.String(72), nullable=False),
    sa.Column("match_run_id", sa.String(36), nullable=False),
    sa.Column("match_snapshot_version", sa.Integer(), nullable=False),
    sa.Column("knowledge_release_id", sa.String(128), nullable=False),
    sa.Column("knowledge_release_hash", sa.String(72), nullable=False),
    sa.Column("source_agent_run_id", sa.String(36), nullable=False),
    sa.Column("source_turn_id", sa.String(36), nullable=False),
    sa.Column("idempotency_key", sa.String(128), nullable=False),
    sa.Column("request_hash", sa.String(72), nullable=False),
    sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(
        ["user_id"],
        ["users.user_id"],
        name="fk_theory_plan_receipts_owner",
        ondelete="CASCADE",
    ),
    sa.ForeignKeyConstraint(
        ["conversation_id"],
        ["agent_conversations.conversation_id"],
        name="fk_theory_plan_receipts_conversation",
        ondelete="CASCADE",
    ),
    sa.ForeignKeyConstraint(
        ["task_id"],
        ["research_tasks.task_id"],
        name="fk_theory_plan_receipts_task",
        ondelete="CASCADE",
    ),
    sa.ForeignKeyConstraint(
        ["match_run_id"],
        ["match_runs.match_run_id"],
        name="fk_theory_plan_receipts_match_run",
        ondelete="CASCADE",
    ),
    sa.UniqueConstraint(
        "user_id",
        "conversation_id",
        "task_id",
        "proposal_id",
        "match_run_id",
        "match_snapshot_version",
        name="uq_theory_plan_receipts_scope",
    ),
    sa.UniqueConstraint(
        "user_id",
        "conversation_id",
        "task_id",
        "idempotency_key",
        name="uq_theory_plan_receipts_idempotency",
    ),
    sa.Index("ix_theory_plan_receipts_conversation", "conversation_id"),
    sa.Index("ix_theory_plan_receipts_task", "task_id"),
    sa.Index("ix_theory_plan_receipts_match_run", "match_run_id"),
)
