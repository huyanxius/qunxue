"""Immutable policy and correlated lifecycle fence for known-handle read grants."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.selectable import Exists

from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_jobs as jobs,
)
from qunxue_api.adapters.sqlite.research_material_transcription_job_model import (
    research_material_transcription_read_budgets as budgets,
)


@dataclass(frozen=True, slots=True)
class KnownTaskReadBudget:
    """Local automation limits, not an assertion about remote retention."""

    maximum_attempts: int = 120
    lifetime: timedelta = timedelta(hours=2)

    def __post_init__(self) -> None:
        if type(self.maximum_attempts) is not int or not 1 <= self.maximum_attempts <= 10_000:
            raise ValueError("known-task maximum read attempts must be between 1 and 10000")
        if not isinstance(self.lifetime, timedelta) or not timedelta() < self.lifetime <= timedelta(
            days=7
        ):
            raise ValueError("known-task read lifetime must be positive and at most seven days")


DEFAULT_KNOWN_TASK_READ_BUDGET = KnownTaskReadBudget()


def matching_read_budget() -> tuple[ColumnElement[bool], ...]:
    return (
        budgets.c.parse_id == jobs.c.parse_id,
        budgets.c.provider_key == jobs.c.provider_key,
        budgets.c.provider_task_id == jobs.c.provider_task_id,
    )


def active_read_budget(now: datetime) -> Exists:
    """The last granted attempt may finish; it cannot be succeeded by another grant."""
    return (
        select(1)
        .select_from(budgets)
        .where(
            *matching_read_budget(),
            budgets.c.bound_at <= now,
            budgets.c.deadline_at > now,
            budgets.c.attempts_granted > 0,
        )
        .correlate(jobs)
        .exists()
    )
