"""Idempotent research writes shared by document, proposal and method applications."""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID


@dataclass(frozen=True, slots=True)
class ResearchDocumentMutationReceipt:
    request_id: UUID
    user_id: UUID
    idempotency_key: str
    operation: str
    request_hash: str
    status: str
    result_id: UUID | None = None
    result_version: int | None = None


class ResearchDocumentMutationRepository(Protocol):
    def claim(
        self,
        *,
        user_id: UUID,
        idempotency_key: str,
        operation: str,
        request_hash: str,
    ) -> ResearchDocumentMutationReceipt: ...

    def complete(
        self,
        *,
        request_id: UUID,
        result_id: UUID,
        result_version: int,
    ) -> ResearchDocumentMutationReceipt: ...

    def fail(self, *, request_id: UUID) -> ResearchDocumentMutationReceipt: ...
