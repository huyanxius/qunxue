import json
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from qunxue_api.adapters.sqlite.research_project_audit_model import (
    ResearchProjectAuditEventRow,
    ResearchProjectExchangeRunRow,
)
from qunxue_api.modules.research_exchange import (
    AuditActorType,
    ResearchAuditEvent,
    ResearchAuditEventType,
    ResearchExchangeDirection,
    ResearchExchangeRun,
    ResearchExchangeStatus,
)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class SqliteResearchProjectAuditRepository:
    def __init__(self, session: Session) -> None:
        self._session = session

    def append_event(self, event: ResearchAuditEvent) -> ResearchAuditEvent:
        self._session.add(
            ResearchProjectAuditEventRow(
                event_id=str(event.event_id),
                user_id=str(event.user_id),
                task_id=str(event.task_id),
                event_type=event.event_type.value,
                object_type=event.object_type,
                object_id=event.object_id,
                object_version=event.object_version,
                actor_type=event.actor_type.value,
                actor_id=event.actor_id,
                payload=event.payload,
                occurred_at=event.occurred_at,
            )
        )
        self._session.flush()
        return event

    def list_events(self, *, user_id: UUID, task_id: UUID) -> tuple[ResearchAuditEvent, ...]:
        rows = self._session.scalars(
            select(ResearchProjectAuditEventRow)
            .where(
                ResearchProjectAuditEventRow.user_id == str(user_id),
                ResearchProjectAuditEventRow.task_id == str(task_id),
            )
            .order_by(
                ResearchProjectAuditEventRow.occurred_at,
                ResearchProjectAuditEventRow.event_id,
            )
        ).all()
        return tuple(
            ResearchAuditEvent(
                event_id=UUID(row.event_id),
                user_id=UUID(row.user_id),
                task_id=UUID(row.task_id),
                event_type=ResearchAuditEventType(row.event_type),
                object_type=row.object_type,
                object_id=row.object_id,
                object_version=row.object_version,
                actor_type=AuditActorType(row.actor_type),
                actor_id=row.actor_id,
                payload=row.payload,
                occurred_at=_utc(row.occurred_at),
            )
            for row in rows
        )

    def save_exchange(self, value: ResearchExchangeRun) -> ResearchExchangeRun:
        identity = {
            "exchange_id": str(value.exchange_id),
            "user_id": str(value.user_id),
            "task_id": str(value.task_id),
            "direction": value.direction.value,
            "format": value.format,
            "format_version": value.format_version,
            "idempotency_key": value.idempotency_key,
        }
        changes: dict[str, object] = {
            "status": value.status.value,
            "completed_at": value.completed_at,
            "error_code": value.error_code,
        }
        row = self._session.get(
            ResearchProjectExchangeRunRow, identity["exchange_id"], populate_existing=True
        )
        if row is not None and (
            any(getattr(row, field) != expected for field, expected in identity.items())
            or _utc(row.created_at) != _utc(value.created_at)
        ):
            raise ValueError("exchange identity cannot be reassigned")

        report = value.loss_report
        if row is None or row.artifact_sha256 is None:
            changes.update(artifact_sha256=value.artifact_sha256, loss_report=report)
        elif (
            row.artifact_sha256 != value.artifact_sha256
            # JSON distinguishes true, 1 and 1.0 even though Python considers them equal.
            or json.dumps(row.loss_report, sort_keys=True) != json.dumps(report, sort_keys=True)
        ):
            raise ValueError("recorded artifact and loss report cannot be replaced")
        elif (
            row.status == value.status.value
            and row.error_code == value.error_code
            and (_utc(row.completed_at) if row.completed_at is not None else None)
            == value.completed_at
        ):
            # Replaying the original outcome must not acquire a SQLite writer lock.
            return value

        if row is None:
            self._session.add(
                ResearchProjectExchangeRunRow(**identity, **changes, created_at=value.created_at)
            )
            self._session.flush()
            return value

        # A second session can finalize after our SELECT. Only the first writer of
        # an unbound receipt may set its hash and report; never reassign its scope.
        saved = self._session.scalar(
            update(ResearchProjectExchangeRunRow)
            .filter_by(**identity)
            .where(
                ResearchProjectExchangeRunRow.created_at == row.created_at,
                ResearchProjectExchangeRunRow.status == row.status,
                ResearchProjectExchangeRunRow.artifact_sha256 == row.artifact_sha256,
            )
            .values(**changes)
            .returning(ResearchProjectExchangeRunRow.exchange_id)
        )
        if saved is None:
            raise ValueError("concurrent exchange result cannot be replaced")
        return value

    def get_exchange(
        self, *, exchange_id: UUID, user_id: UUID, task_id: UUID
    ) -> ResearchExchangeRun | None:
        row = self._session.scalar(
            select(ResearchProjectExchangeRunRow).where(
                ResearchProjectExchangeRunRow.exchange_id == str(exchange_id),
                ResearchProjectExchangeRunRow.user_id == str(user_id),
                ResearchProjectExchangeRunRow.task_id == str(task_id),
            )
        )
        if row is None:
            return None
        return ResearchExchangeRun(
            exchange_id=UUID(row.exchange_id),
            user_id=UUID(row.user_id),
            task_id=UUID(row.task_id),
            direction=ResearchExchangeDirection(row.direction),
            format=row.format,
            format_version=row.format_version,
            idempotency_key=row.idempotency_key,
            status=ResearchExchangeStatus(row.status),
            artifact_sha256=row.artifact_sha256,
            loss_report=row.loss_report,
            created_at=_utc(row.created_at),
            completed_at=_utc(row.completed_at) if row.completed_at is not None else None,
            error_code=row.error_code,
        )

    def get_exchange_by_idempotency(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        direction: ResearchExchangeDirection,
        idempotency_key: str,
    ) -> ResearchExchangeRun | None:
        row = self._session.scalar(
            select(ResearchProjectExchangeRunRow).where(
                ResearchProjectExchangeRunRow.user_id == str(user_id),
                ResearchProjectExchangeRunRow.task_id == str(task_id),
                ResearchProjectExchangeRunRow.direction == direction.value,
                ResearchProjectExchangeRunRow.idempotency_key == idempotency_key,
            )
        )
        if row is None:
            return None
        return self.get_exchange(
            exchange_id=UUID(row.exchange_id),
            user_id=user_id,
            task_id=task_id,
        )
