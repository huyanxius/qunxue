"""Durable B-only receipt storage and current project binding in one SQLite session."""

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import insert, or_, select, tuple_, update
from sqlalchemy.engine import RowMapping
from sqlalchemy.orm import Session

from qunxue_api.adapters.sqlite.agent_conversation_model import (
    AgentConversationRow,
    AgentMessageRow,
    AgentRunRow,
)
from qunxue_api.adapters.sqlite.agent_conversation_repository import _turn_material_visibility
from qunxue_api.adapters.sqlite.agent_theory_plan_confirmation_receipt_model import (
    agent_theory_plan_confirmation_receipts as receipts,
)
from qunxue_api.adapters.sqlite.agent_theory_presentation import recorded_theory_plan_presentation
from qunxue_api.adapters.sqlite.identity_model import UserRow, UserSessionRow
from qunxue_api.adapters.sqlite.knowledge_catalog import _PRE_REVIEWED_BUILD_CONFIG_VERSION
from qunxue_api.adapters.sqlite.knowledge_catalog_model import KnowledgeReleaseRow
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialParseVersionRow,
    ResearchMaterialRow,
)
from qunxue_api.adapters.sqlite.shared_knowledge import SqliteSharedKnowledgeRepository
from qunxue_api.adapters.sqlite.theory_matching import (
    SqliteMatchingRequestRepository,
    SqliteMatchRunRepository,
)
from qunxue_api.modules.agent_conversation import (
    AgentCitation,
    AgentTheoryPlanPresentation,
    TheoryPlanConfirmationScope,
    TheoryPlanPresentationEvidence,
    TheoryPlanReceipt,
    TheoryPlanReceiptRecord,
)
from qunxue_api.modules.identity import AccountStatus
from qunxue_api.modules.knowledge_catalog import KnowledgeReleaseLevel
from qunxue_api.modules.research_intake import ProjectLifecycleStatus
from qunxue_api.modules.research_materials import MaterialStatus
from qunxue_api.modules.shared_knowledge import SharedKnowledgeService, SharedKnowledgeUnavailable
from qunxue_api.modules.theory_matching import MatchRunSnapshot, MatchRunStatus


class SqliteTheoryPlanConfirmationStore:
    def __init__(
        self,
        session: Session,
        *,
        allows_match: Callable[[UUID, MatchRunSnapshot], bool],
    ) -> None:
        self._session = session
        self._allows_match = allows_match

    def session_is_active(self, user_id: UUID, session_id: UUID, *, now: datetime) -> bool:
        return self._session.scalar(
            select(UserSessionRow.session_id)
            .join(UserRow, UserRow.user_id == UserSessionRow.user_id)
            .where(
                UserSessionRow.session_id == str(session_id),
                UserSessionRow.user_id == str(user_id),
                UserRow.status == AccountStatus.ACTIVE.value,
                UserSessionRow.revoked_at.is_(None),
                UserSessionRow.expires_at > now,
            )
        ) is not None

    def owns_scope(self, scope: TheoryPlanConfirmationScope) -> bool:
        return self._session.scalar(
            select(AgentConversationRow.conversation_id)
            .join(ResearchTaskRow, ResearchTaskRow.task_id == (
                AgentConversationRow.current_research_task_id
            ))
            .where(
                AgentConversationRow.conversation_id == str(scope.conversation_id),
                AgentConversationRow.user_id == str(scope.user_id),
                ResearchTaskRow.task_id == str(scope.task_id),
                ResearchTaskRow.user_id == str(scope.user_id),
            )
        ) is not None

    def current_presentation(
        self, scope: TheoryPlanConfirmationScope, *, now: datetime,
    ) -> TheoryPlanPresentationEvidence | None:
        task = self._session.get(ResearchTaskRow, str(scope.task_id))
        if (
            task is None
            or task.user_id != str(scope.user_id)
            or task.lifecycle_status == ProjectLifecycleStatus.ARCHIVED.value
            or task.current_theory_plan_id is not None
        ):
            return None
        evidence = self._latest_confirmable_theory_plan(
            user_id=scope.user_id, conversation_id=scope.conversation_id,
            task_id=scope.task_id, now=now,
        )
        if evidence is None:
            return None
        return evidence if self._matches_eligible_version(scope, task, evidence) else None

    def _matches_eligible_version(
        self, scope: TheoryPlanConfirmationScope, task: ResearchTaskRow,
        evidence: TheoryPlanPresentationEvidence,
    ) -> bool:
        shown = evidence.presentation
        if (
            task.current_match_run_id != str(shown.match_run_id)
            or not SqliteMatchingRequestRepository(self._session).owns(
                user_id=scope.user_id, match_run_id=shown.match_run_id
            )
        ):
            return False
        match = SqliteMatchRunRepository(self._session).get(shown.match_run_id)
        if (
            match is None
            or match.task_id != scope.task_id
            or match.version != shown.match_snapshot_version
            or match.status not in {
                MatchRunStatus.AWAITING_DECISION, MatchRunStatus.PARTIAL_FAILURE
            }
            or (
                match.status is MatchRunStatus.PARTIAL_FAILURE
                and not match.partial_completion_acknowledged
            )
        ):
            return False
        release = self._session.get(KnowledgeReleaseRow, shown.knowledge_release_id)
        return (
            release is not None
            and release.level == KnowledgeReleaseLevel.FINAL.value
            and release.build_config_version == _PRE_REVIEWED_BUILD_CONFIG_VERSION
            and release.content_hash == evidence.release_hash
            and match.knowledge_release.knowledge_release_id == release.knowledge_release_id
            and match.knowledge_release.content_hash == release.content_hash
            and self._allows_match(scope.user_id, match)
        )

    def _latest_confirmable_theory_plan(
        self, *, user_id: UUID, conversation_id: UUID, task_id: UUID, now: datetime,
    ) -> TheoryPlanPresentationEvidence | None:
        """Examine only the latest completed pair. Never reach backwards for a marked draft."""
        owner = self._session.scalar(
            select(AgentConversationRow).where(
                AgentConversationRow.conversation_id == str(conversation_id),
                AgentConversationRow.user_id == str(user_id),
                AgentConversationRow.current_research_task_id == str(task_id),
            )
        )
        if owner is None or self._session.scalar(
            select(AgentRunRow.run_id).where(
                AgentRunRow.conversation_id == str(conversation_id),
                AgentRunRow.user_id == str(user_id),
                AgentRunRow.status == "running",
                AgentRunRow.cancel_requested.is_(False),
                or_(AgentRunRow.lease_expires_at.is_(None), AgentRunRow.lease_expires_at > now),
            ).limit(1)
        ) is not None:
            return None
        latest = self._session.scalars(
            select(AgentMessageRow)
            .where(AgentMessageRow.conversation_id == str(conversation_id))
            .order_by(AgentMessageRow.sequence.desc(), AgentMessageRow.message_id.desc())
            .limit(2)
        ).all()
        if len(latest) != 2:
            return None
        assistant, human = latest
        if (
            assistant.role != "assistant"
            or human.role != "user"
            or assistant.turn_id != human.turn_id
            or assistant.sequence != human.sequence + 1
        ):
            return None
        runs = self._session.scalars(
            select(AgentRunRow).where(
                AgentRunRow.conversation_id == str(conversation_id),
                AgentRunRow.user_id == str(user_id),
                AgentRunRow.turn_id == assistant.turn_id,
                AgentRunRow.status == "completed",
            ).limit(2)
        ).all()
        if len(runs) != 1:
            return None
        return self._visible_source_evidence(owner, assistant, runs[0])

    def _visible_source_evidence(
        self, owner: AgentConversationRow, assistant: AgentMessageRow, run: AgentRunRow,
    ) -> TheoryPlanPresentationEvidence | None:
        evidence = recorded_theory_plan_presentation(
            run, owner=owner.user_id, task_id=owner.current_research_task_id,
            assistant_answer=assistant.content,
        )
        if evidence is None:
            return None
        attachments = {
            str(item["material_id"]): str(item["parse_id"])
            for item in (run.material_attachments or [])
        }
        citations, unavailable, deleted = _turn_material_visibility(
            assistant, tuple(run.tool_summary or ()),
            attachments=attachments, session=self._session, owner=owner,
        )
        if unavailable or deleted or not _live_confirmation_sources(
            self._session, owner, citations=citations, attachments=attachments
        ):
            return None
        return evidence

    def find_by_key(
        self, scope: TheoryPlanConfirmationScope, idempotency_key: str,
    ) -> TheoryPlanReceiptRecord | None:
        row = self._session.execute(
            select(receipts).where(*_owned(scope), receipts.c.idempotency_key == idempotency_key)
        ).mappings().one_or_none()
        return _receipt_record(row) if row is not None else None

    def has_receipt_for_version(
        self, scope: TheoryPlanConfirmationScope, shown: AgentTheoryPlanPresentation,
    ) -> bool:
        return self._session.scalar(
            select(receipts.c.receipt_id).where(
                *_owned(scope),
                receipts.c.proposal_id == str(shown.proposal_id),
                receipts.c.match_run_id == str(shown.match_run_id),
                receipts.c.match_snapshot_version == shown.match_snapshot_version,
            )
        ) is not None

    def insert(
        self, scope: TheoryPlanConfirmationScope, idempotency_key: str,
        record: TheoryPlanReceiptRecord,
    ) -> None:
        receipt, evidence = record.receipt, record.evidence
        shown = evidence.presentation
        self._session.execute(insert(receipts).values(
            receipt_id=str(receipt.receipt_id),
            user_id=str(scope.user_id),
            conversation_id=str(scope.conversation_id),
            task_id=str(scope.task_id),
            proposal_id=str(shown.proposal_id),
            proposal_hash=shown.proposal_hash,
            match_run_id=str(shown.match_run_id),
            match_snapshot_version=shown.match_snapshot_version,
            knowledge_release_id=shown.knowledge_release_id,
            knowledge_release_hash=evidence.release_hash,
            source_agent_run_id=str(shown.source_run_id),
            source_turn_id=str(shown.source_turn_id),
            idempotency_key=idempotency_key,
            request_hash=record.request_hash,
            confirmed_at=receipt.confirmed_at,
        ))

    def revoke(
        self, scope: TheoryPlanConfirmationScope, receipt_id: UUID, *, now: datetime,
    ) -> TheoryPlanReceipt | None:
        criteria = (*_owned(scope), receipts.c.receipt_id == str(receipt_id))
        revoked = self._session.execute(
            update(receipts).where(
                *criteria, receipts.c.revoked_at.is_(None)
            ).values(revoked_at=now).returning(*_RECEIPT_FIELDS)
        ).mappings().one_or_none()
        if revoked is None:
            revoked = self._session.execute(
                select(*_RECEIPT_FIELDS).where(*criteria)
            ).mappings().one_or_none()
        return _receipt(revoked) if revoked is not None else None


_RECEIPT_FIELDS = (receipts.c.receipt_id, receipts.c.confirmed_at, receipts.c.revoked_at)


def _owned(scope: TheoryPlanConfirmationScope):
    return (
        receipts.c.user_id == str(scope.user_id),
        receipts.c.conversation_id == str(scope.conversation_id),
        receipts.c.task_id == str(scope.task_id),
    )


def _receipt_record(row: RowMapping) -> TheoryPlanReceiptRecord:
    return TheoryPlanReceiptRecord(
        receipt=_receipt(row),
        evidence=TheoryPlanPresentationEvidence(
            presentation=AgentTheoryPlanPresentation(
                proposal_id=UUID(row["proposal_id"]),
                proposal_hash=row["proposal_hash"],
                source_run_id=UUID(row["source_agent_run_id"]),
                source_turn_id=UUID(row["source_turn_id"]),
                match_run_id=UUID(row["match_run_id"]),
                match_snapshot_version=row["match_snapshot_version"],
                knowledge_release_id=row["knowledge_release_id"],
            ),
            release_hash=row["knowledge_release_hash"],
        ),
        request_hash=row["request_hash"],
    )


def _receipt(row: RowMapping) -> TheoryPlanReceipt:
    def utc(value: datetime) -> datetime:
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)

    return TheoryPlanReceipt(
        receipt_id=UUID(row["receipt_id"]),
        confirmed_at=utc(row["confirmed_at"]),
        revoked_at=utc(row["revoked_at"]) if row["revoked_at"] is not None else None,
    )


def _live_confirmation_sources(
    session: Session,
    owner: AgentConversationRow,
    *,
    citations: tuple[AgentCitation, ...],
    attachments: dict[str, str],
) -> bool:
    """Receipts require current parses and access, even when history remains readable."""
    personal = set(attachments.items())
    shared_citations = []
    for citation in citations:
        if citation.source_kind == "shared_material":
            shared_citations.append(citation)
        elif citation.material_id is not None:
            if citation.parse_id is None:
                return False
            personal.add((citation.material_id, citation.parse_id))
    if personal:
        material = ResearchMaterialRow
        parse = ResearchMaterialParseVersionRow
        live = set(session.execute(
            select(material.material_id, parse.parse_id)
            .join(parse, (parse.material_id == material.material_id)
                  & (parse.parse_id == material.current_parse_id))
            .where(
                tuple_(material.material_id, parse.parse_id).in_(personal),
                material.user_id == owner.user_id,
                material.status == MaterialStatus.READY.value,
                parse.status == MaterialStatus.READY.value,
            )
        ).tuples())
        if live != personal:
            return False
    if not shared_citations:
        return True
    if not owner.reference_knowledge_base_id:
        return False
    # Reuse the canonical document permission seam, including its attachment,
    # parse and availability policy. Do not model part of that policy in SQL here.
    shared = SharedKnowledgeService(SqliteSharedKnowledgeRepository(session))
    for citation in shared_citations:
        if (
            citation.knowledge_base_id != owner.reference_knowledge_base_id
            or not citation.material_id
            or not citation.parse_id
        ):
            return False
        try:
            document = shared.source(
                UUID(owner.user_id), UUID(citation.knowledge_base_id),
                UUID(citation.material_id), citation.segment_id,
            )
        except (ValueError, SharedKnowledgeUnavailable):
            return False
        if str(document.parse_id) != citation.parse_id:
            return False
    return True
