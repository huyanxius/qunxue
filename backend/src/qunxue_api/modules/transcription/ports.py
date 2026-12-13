"""Ports implemented by existing or separately operated transcription services."""

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from hashlib import sha256
from typing import Protocol, TypeGuard, runtime_checkable
from uuid import UUID

from qunxue_api.modules.transcription.domain import ParsedTranscript, ProcessingLocation


@runtime_checkable
class TranscriptionProvider(Protocol):
    @property
    def available(self) -> bool: ...

    @property
    def name(self) -> str | None: ...

    @property
    def processing_location(self) -> ProcessingLocation: ...

    def transcribe(
        self,
        *,
        filename: str,
        media_type: str,
        content: bytes,
    ) -> ParsedTranscript: ...


class UnavailableTranscriptionProvider:
    @property
    def available(self) -> bool:
        return False

    @property
    def name(self) -> str | None:
        return None

    @property
    def processing_location(self) -> ProcessingLocation:
        return ProcessingLocation.LOCAL

    def transcribe(self, **_kwargs: object) -> ParsedTranscript:
        from qunxue_api.modules.transcription.errors import TranscriptionUnavailable

        raise TranscriptionUnavailable("automatic transcription is not configured")


@dataclass(frozen=True, slots=True)
class TranscriptionWorkerIdentity:
    """The scope is a non-secret deployment/tenant/region/model generation identifier."""

    provider_name: str
    configuration_scope: str = field(repr=False)
    processing_location: ProcessingLocation
    key: str = field(init=False, repr=False)

    def __post_init__(self) -> None:
        for value in (self.provider_name, self.configuration_scope):
            if not value.strip() or len(value) > 128:
                raise ValueError("worker provider identity must be 1 to 128 characters")
        if not isinstance(self.processing_location, ProcessingLocation):
            raise ValueError("worker processing location must be explicit")
        identity = json.dumps(
            [self.provider_name, self.configuration_scope, self.processing_location.value],
            separators=(",", ":"),
        ).encode("utf-8")
        object.__setattr__(self, "key", "transcription-worker:v1:" + sha256(identity).hexdigest())


class KnownTaskState(StrEnum):
    PENDING = "pending"
    UNAVAILABLE = "unavailable"
    READY = "ready"
    EXPIRED = "expired"


@dataclass(frozen=True, slots=True)
class KnownTaskObservation:
    task_id: str = field(repr=False)
    state: KnownTaskState
    transcript: ParsedTranscript | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if not isinstance(self.state, KnownTaskState):
            raise ValueError("known task observation state must be explicit")
        if self.state is KnownTaskState.READY:
            if not isinstance(self.transcript, ParsedTranscript):
                raise ValueError("a ready observation requires a parsed transcript")
        elif self.transcript is not None:
            raise ValueError("only a ready observation may carry a transcript")


_TASK_ID = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._~-]{0,255}")


def valid_transcription_handle(value: object) -> TypeGuard[str]:
    return isinstance(value, str) and _TASK_ID.fullmatch(value) is not None


class CheckpointedTranscriptionProvider(Protocol):
    """A trusted provider port for an explicitly bounded worker step.

    Submit at most once, calling effect_is_current before every external stage,
    including any upload. Return only the direct reply's exact task ID. If it is unknown,
    return None or raise a sanitized TranscriptionError; neither permits a retry.
    Known-task reads must use read_is_current before every
    request and return EXPIRED only on affirmative evidence for that exact ID;
    absence of a link, 403/404, and timeout are not proof of expiry.
    """

    @property
    def identity(self) -> TranscriptionWorkerIdentity: ...

    def submit_once(
        self,
        *,
        filename: str,
        media_type: str,
        content: bytes,
        effect_is_current: Callable[[], bool],
    ) -> str | None: ...

    def read_known_task(
        self, task_id: str, *, read_is_current: Callable[[str], bool]
    ) -> KnownTaskObservation | None: ...


class TranscriptionJobGateway(Protocol):
    """Request-side admission and lookup only. Media never passes through this port."""

    @property
    def available(self) -> bool: ...

    @property
    def name(self) -> str: ...

    def start(
        self,
        *,
        user_id: UUID,
        task_id: UUID,
        material_id: UUID,
        idempotency_key: str,
        expected_base_parse_id: UUID | None,
    ) -> UUID: ...
