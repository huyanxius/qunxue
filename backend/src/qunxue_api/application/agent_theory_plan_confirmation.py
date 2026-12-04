"""An authenticated human can issue/withdraw a receipt, never apply a plan here."""

import json
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import asdict
from datetime import UTC, datetime
from hashlib import sha256
from uuid import UUID, uuid4

from qunxue_api.modules.agent_conversation import (
    AgentTheoryPlanPresentation,
    TheoryPlanConfirmationConflict,
    TheoryPlanConfirmationIdempotencyConflict,
    TheoryPlanConfirmationScope,
    TheoryPlanConfirmationScopeNotFound,
    TheoryPlanConfirmationStore,
    TheoryPlanReceipt,
    TheoryPlanReceiptRecord,
)
from qunxue_api.modules.identity import Unauthenticated


class TheoryPlanConfirmationApplication:
    def __init__(
        self,
        transaction: Callable[[bool], AbstractContextManager[TheoryPlanConfirmationStore]],
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._transaction = transaction
        self._clock = clock

    def require_owned_scope(self, scope: TheoryPlanConfirmationScope, session_id: UUID) -> None:
        with self._transaction(False) as store:
            self._authorize(store, scope, session_id, self._clock())

    def issue(
        self,
        scope: TheoryPlanConfirmationScope,
        session_id: UUID,
        shown: AgentTheoryPlanPresentation,
        idempotency_key: str,
    ) -> tuple[TheoryPlanReceipt, bool]:
        with self._transaction(True) as store:
            now = self._clock()
            self._authorize(store, scope, session_id, now)
            evidence = store.current_presentation(scope, now=now)
            if evidence is None or evidence.presentation != shown:
                raise TheoryPlanConfirmationConflict
            request_hash = _request_hash(scope, evidence.presentation, evidence.release_hash)
            previous = store.find_by_key(scope, idempotency_key)
            if previous is not None:
                if (
                    previous.request_hash != request_hash
                    or previous.evidence != evidence
                    or previous.receipt.revoked_at is not None
                ):
                    raise TheoryPlanConfirmationIdempotencyConflict
                return previous.receipt, False
            if store.has_receipt_for_version(scope, shown):
                raise TheoryPlanConfirmationIdempotencyConflict
            receipt = TheoryPlanReceipt(receipt_id=uuid4(), confirmed_at=now)
            store.insert(scope, idempotency_key, TheoryPlanReceiptRecord(
                receipt=receipt,
                evidence=evidence,
                request_hash=request_hash,
            ))
            return receipt, True

    def revoke(
        self,
        scope: TheoryPlanConfirmationScope,
        session_id: UUID,
        receipt_id: UUID,
    ) -> TheoryPlanReceipt:
        """Allow withdrawal even when the confirmed draft is no longer current."""
        with self._transaction(True) as store:
            now = self._clock()
            self._authorize(store, scope, session_id, now)
            receipt = store.revoke(scope, receipt_id, now=now)
            if receipt is None:
                raise TheoryPlanConfirmationScopeNotFound
            return receipt

    @staticmethod
    def _authorize(
        store: TheoryPlanConfirmationStore,
        scope: TheoryPlanConfirmationScope,
        session_id: UUID,
        now: datetime,
    ) -> None:
        # Recheck the same authenticated cookie's server-side identity after
        # acquiring the write transaction; a just-revoked session cannot act.
        if not store.session_is_active(scope.user_id, session_id, now=now):
            raise Unauthenticated
        if not store.owns_scope(scope):
            raise TheoryPlanConfirmationScopeNotFound


def _request_hash(
    scope: TheoryPlanConfirmationScope, shown: AgentTheoryPlanPresentation, release_hash: str
) -> str:
    payload = json.dumps(
        {
            "type": "agent-theory-plan-confirmation/v1",
            "scope": asdict(scope),
            "message": "确认",
            "shown": asdict(shown),
            "release_hash": release_hash,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=str,
    ).encode()
    return f"sha256:{sha256(payload).hexdigest()}"
