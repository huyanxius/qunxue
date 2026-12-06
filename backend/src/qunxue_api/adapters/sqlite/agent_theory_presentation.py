"""Record only server-rendered M4 presentations on the existing completed run."""

from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal, Protocol
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from qunxue_api.adapters.sqlite.agent_conversation_model import (
    AgentConversationRow,
    AgentMessageRow,
    AgentRunRow,
)
from qunxue_api.modules.agent_conversation import (
    AgentTheoryPlanPresentation,
    TheoryPlanPresentationEvidence,
)
from qunxue_api.modules.research_intake import ResearchTaskRepository
from qunxue_api.modules.theory_matching import MatchRunSnapshot

_SNAPSHOT_KEY = "_completed_theory_plan_presentation"
_HASH_PATTERN = r"^sha256:[0-9a-f]{64}$"


class OwnedMatchReader(Protocol):
    def __call__(self, match_run_id: UUID, *, user_id: UUID) -> MatchRunSnapshot: ...


class _StoredPresentation(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal[1]
    proposal_id: UUID
    proposal_hash: str = Field(pattern=_HASH_PATTERN)
    source_run_id: UUID
    source_turn_id: UUID
    match_run_id: UUID
    match_snapshot_version: int = Field(ge=1, strict=True)
    knowledge_release_id: str = Field(min_length=1, max_length=128)
    release_hash: str = Field(min_length=1, max_length=128)
    task_id: UUID
    attempt_hash: str = Field(pattern=_HASH_PATTERN)
    display_hash: str = Field(pattern=_HASH_PATTERN)
    display_chars: int = Field(ge=1, strict=True)


@dataclass(frozen=True, slots=True)
class PendingTheoryPlanPresentation:
    owner: UUID
    conversation: UUID
    expires_at: datetime
    value: _StoredPresentation
    proposal: dict[str, object]


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _digest(value: str) -> str:
    return f"sha256:{sha256(value.encode()).hexdigest()}"


def _matches_answer(value: _StoredPresentation, answer: str) -> bool:
    size = value.display_chars
    return (
        len(answer) >= size
        and (len(answer) == size or answer[-size - 2 : -size] == "\n\n")
        and _digest(answer[-size:]) == value.display_hash
    )


def _attempt_matches(value: _StoredPresentation, run: AgentRunRow) -> bool:
    return bool(run.lease_token) and _digest(run.lease_token) == value.attempt_hash


def project_theory_plan_presentation(
    run: AgentRunRow | None, *, owner: str, task_id: str | None, assistant_answer: str
) -> AgentTheoryPlanPresentation | None:
    """Read from an already owner-scoped, completed run, never from a tool trace."""
    evidence = recorded_theory_plan_presentation(
        run, owner=owner, task_id=task_id, assistant_answer=assistant_answer
    )
    return evidence.presentation if evidence is not None else None


def recorded_theory_plan_presentation(
    run: AgentRunRow | None, *, owner: str, task_id: str | None, assistant_answer: str
) -> TheoryPlanPresentationEvidence | None:
    """Verify the same completed render and preserve the private bound release digest."""
    if (
        run is None
        or run.user_id != owner
        or run.status != "completed"
        or run.completed_at is None
        or run.cancel_requested
    ):
        return None
    raw = (
        run.request_snapshot.get(_SNAPSHOT_KEY) if isinstance(run.request_snapshot, dict) else None
    )
    if raw is None:
        return None
    try:
        value = _StoredPresentation.model_validate(raw)
    except ValidationError:
        return None
    if (
        task_id != str(value.task_id)
        or run.run_id != str(value.source_run_id)
        or run.turn_id != str(value.source_turn_id)
        or not _attempt_matches(value, run)
        or not _matches_answer(value, assistant_answer)
    ):
        return None
    return TheoryPlanPresentationEvidence(
        presentation=AgentTheoryPlanPresentation(
            proposal_id=value.proposal_id,
            proposal_hash=value.proposal_hash,
            source_run_id=value.source_run_id,
            source_turn_id=value.source_turn_id,
            match_run_id=value.match_run_id,
            match_snapshot_version=value.match_snapshot_version,
            knowledge_release_id=value.knowledge_release_id,
        ),
        release_hash=value.release_hash,
    )


class SqliteTheoryPlanPresentations:
    """One scope, one database session; no independent commit or approval side effect."""

    def __init__(
        self,
        session: Session,
        *,
        tasks: ResearchTaskRepository,
        owned_match: OwnedMatchReader,
        allows_match: Callable[[UUID, MatchRunSnapshot], bool],
    ) -> None:
        self._session = session
        self._tasks = tasks
        self._owned_match = owned_match
        self._allows_match = allows_match

    def _run(self, owner: UUID, conversation: UUID, run_id: UUID) -> AgentRunRow | None:
        return self._session.scalar(
            select(AgentRunRow)
            .where(
                AgentRunRow.run_id == str(run_id),
                AgentRunRow.user_id == str(owner),
                AgentRunRow.conversation_id == str(conversation),
            )
            .execution_options(populate_existing=True)
        )

    def _match(self, owner: UUID, conversation: UUID) -> MatchRunSnapshot | None:
        bound = self._session.scalar(
            select(AgentConversationRow.current_research_task_id).where(
                AgentConversationRow.conversation_id == str(conversation),
                AgentConversationRow.user_id == str(owner),
            )
        )
        if bound is None:
            return None
        task = self._tasks.get(UUID(bound), owner)
        if (
            task is None
            or task.lifecycle_status.value == "archived"
            or task.current_match_run_id is None
        ):
            return None
        try:
            match = self._owned_match(task.current_match_run_id, user_id=owner)
        except LookupError:
            return None
        if match.task_id != task.task_id or not self._allows_match(owner, match):
            return None
        return match

    def capture_render(
        self,
        *,
        owner: UUID,
        conversation: UUID,
        run_id: UUID,
        turn_id: UUID,
        display: str,
        proposal: dict[str, object],
        is_canonical: Callable[[MatchRunSnapshot], bool],
    ) -> PendingTheoryPlanPresentation | None:
        run = self._run(owner, conversation, run_id)
        if (
            run is None
            or run.status != "running"
            or run.turn_id is not None
            or run.cancel_requested
            or not run.lease_token
            or run.lease_expires_at is None
        ):
            return None
        expires = _utc(run.lease_expires_at)
        if expires <= datetime.now(UTC):
            return None
        match = self._match(owner, conversation)
        if match is None or not is_canonical(match):
            return None
        display = display.strip()
        try:
            value = _StoredPresentation(
                schema_version=1,
                proposal_id=proposal["plan_id"],
                proposal_hash=proposal["content_hash"],
                source_run_id=run_id,
                source_turn_id=turn_id,
                match_run_id=match.match_run_id,
                match_snapshot_version=match.version,
                knowledge_release_id=match.knowledge_release.knowledge_release_id,
                release_hash=match.knowledge_release.content_hash,
                task_id=match.task_id,
                attempt_hash=_digest(run.lease_token),
                display_hash=_digest(display),
                display_chars=len(display),
            )
        except (KeyError, ValidationError):
            return None
        return PendingTheoryPlanPresentation(
            owner, conversation, expires, value, deepcopy(proposal)
        )

    def record_completed(self, pending: PendingTheoryPlanPresentation, *, turn_id: UUID) -> None:
        value = pending.value
        # Never manufacture evidence outside the existing finished-turn savepoint.
        if turn_id != value.source_turn_id or not self._session.in_nested_transaction():
            return
        run = self._run(pending.owner, pending.conversation, value.source_run_id)
        if (
            run is None
            or run.status != "completed"
            or run.completed_at is None
            or _utc(run.completed_at) >= pending.expires_at
            or run.turn_id != str(turn_id)
            or run.cancel_requested
            or not _attempt_matches(value, run)
        ):
            return
        match = self._match(pending.owner, pending.conversation)
        if match is None or (
            match.task_id,
            match.match_run_id,
            match.version,
            match.knowledge_release.knowledge_release_id,
            match.knowledge_release.content_hash,
        ) != (
            value.task_id,
            value.match_run_id,
            value.match_snapshot_version,
            value.knowledge_release_id,
            value.release_hash,
        ):
            return
        # Internal current-call evidence is mandatory above. This check only
        # ensures the same canonical result completed its ordinary tool event.
        trace = next(
            (
                item
                for item in reversed(run.tool_summary)
                if item.get("tool") == "propose_theory_plan" and item.get("phase") == "finished"
            ),
            None,
        )
        if trace is None or trace.get("output") != pending.proposal:
            return
        answers = self._session.scalars(
            select(AgentMessageRow.content)
            .where(
                AgentMessageRow.conversation_id == str(pending.conversation),
                AgentMessageRow.turn_id == str(turn_id),
                AgentMessageRow.role == "assistant",
            )
            .limit(2)
        ).all()
        if len(answers) != 1 or not _matches_answer(value, answers[0]):
            return
        path = f"$.{_SNAPSHOT_KEY}"
        self._session.execute(
            update(AgentRunRow)
            .where(
                AgentRunRow.run_id == str(value.source_run_id),
                AgentRunRow.user_id == str(pending.owner),
                AgentRunRow.conversation_id == str(pending.conversation),
                AgentRunRow.turn_id == str(turn_id),
                AgentRunRow.status == "completed",
                AgentRunRow.lease_token == run.lease_token,
                AgentRunRow.cancel_requested.is_(False),
                func.json_type(AgentRunRow.request_snapshot, path).is_(None),
            )
            .values(
                request_snapshot=func.json_set(
                    AgentRunRow.request_snapshot, path, func.json(value.model_dump_json())
                )
            )
            .execution_options(synchronize_session=False)
        )
        self._session.expire(run, ["request_snapshot"])
