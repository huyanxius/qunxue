"""Run one fenced SQLite checkpoint without holding locks during provider calls."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from hashlib import sha256
from uuid import UUID

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_material_transcription_job_repository import (
    SqliteTranscriptionJobRepository,
    TranscriptionLeaseWindowElapsed,
    TranscriptionPollLease,
    TranscriptionPollRelease,
    TranscriptionRecordingSource,
    TranscriptionSubmissionClaim,
)
from qunxue_api.adapters.sqlite.research_material_transcription_read_budget import (
    DEFAULT_KNOWN_TASK_READ_BUDGET,
    KnownTaskReadBudget,
)
from qunxue_api.adapters.sqlite.research_material_transcription_result_repository import (
    SqliteTranscriptionResultRepository,
    TranscriptionResultLease,
)
from qunxue_api.modules.transcription import (
    CheckpointedTranscriptionProvider,
    KnownTaskObservation,
    KnownTaskState,
    TranscriptionError,
    TranscriptionWorkerIdentity,
)


@dataclass(frozen=True, slots=True)
class KnownTaskBackoff:
    """Next-read delay follows the number of granted reads, not the lease generation."""

    initial: timedelta = timedelta(seconds=2)
    maximum: timedelta = timedelta(minutes=1)

    def __post_init__(self) -> None:
        if not timedelta() < self.initial <= self.maximum <= timedelta(hours=1):
            raise ValueError("read delays must be positive, ordered, and at most one hour")

    def delay(self, read_attempt: int) -> timedelta:
        exponent = min(max(0, read_attempt - 1), (self.maximum // self.initial).bit_length())
        return min(self.initial * (1 << exponent), self.maximum)


_DEFAULT_BACKOFF = KnownTaskBackoff()


class TranscriptionStepOutcome(StrEnum):
    NO_WORK = "no_work"
    FENCE_CLOSED = "fence_closed"
    RECORDING_UNAVAILABLE = "recording_unavailable"
    SUBMISSION_UNCERTAIN = "submission_uncertain"
    SUBMITTED = "submitted"
    READ_DEFERRED = "read_deferred"
    READ_SUSPENDED = "read_suspended"
    SUCCEEDED = "succeeded"
    RESULT_EXPIRED = "result_expired"


class SqliteTranscriptionWorkerStep:
    """One step; queue lifecycle and candidate discovery are separate."""

    def __init__(
        self,
        database: Database,
        *,
        provider: CheckpointedTranscriptionProvider,
        read_original: Callable[[TranscriptionRecordingSource], bytes | None],
        clock: Callable[[], datetime],
        lease_duration: timedelta,
        backoff: KnownTaskBackoff = _DEFAULT_BACKOFF,
        read_budget: KnownTaskReadBudget = DEFAULT_KNOWN_TASK_READ_BUDGET,
    ) -> None:
        if database.engine.dialect.name != "sqlite":
            raise ValueError("transcription worker requires SQLite write locking")
        if lease_duration <= timedelta():
            raise ValueError("transcription worker lease duration must be positive")
        self._jobs = SqliteTranscriptionJobRepository(
            database, clock=clock, read_budget=read_budget
        )
        self._results = SqliteTranscriptionResultRepository(database, clock=clock)
        self._provider = provider
        self._identity: TranscriptionWorkerIdentity = provider.identity
        self._read_original = read_original
        self._clock = clock
        self._lease_duration = lease_duration
        self._backoff = backoff

    def step(self, parse_id: UUID) -> TranscriptionStepOutcome:
        """Attempt one submit or one known-handle poll, never both in one call."""
        identity = self._identity
        if not self._configuration_is_current():
            return TranscriptionStepOutcome.FENCE_CLOSED
        submission = None
        try:
            poll = self._jobs.claim_poll(
                parse_id,
                expires_at=self._clock() + self._lease_duration,
                expected_provider_key=identity.key,
                processing_location=identity.processing_location,
            )
            if poll is None:
                submission = self._jobs.claim_submission(
                    parse_id,
                    expires_at=self._clock() + self._lease_duration,
                    expected_provider_key=identity.key,
                    processing_location=identity.processing_location,
                )
        except TranscriptionLeaseWindowElapsed:
            return TranscriptionStepOutcome.FENCE_CLOSED
        if poll is not None:
            return self._read(poll)
        return self._submit(submission) if submission else TranscriptionStepOutcome.NO_WORK

    def _configuration_is_current(self) -> bool:
        return self._provider.identity == self._identity

    def _submit(self, work: TranscriptionSubmissionClaim) -> TranscriptionStepOutcome:
        if not self._configuration_is_current():
            return TranscriptionStepOutcome.FENCE_CLOSED
        source = work.source
        content = self._read_original(source)
        if (
            not isinstance(content, bytes)
            or not content
            or len(content) != source.size_bytes
            or sha256(content).hexdigest() != source.content_hash
        ):
            return TranscriptionStepOutcome.RECORDING_UNAVAILABLE
        if not self._configuration_is_current():
            return TranscriptionStepOutcome.FENCE_CLOSED
        intent = self._jobs.mark_submission_uncertain(
            work.lease,
            expected_provider_key=self._identity.key,
            processing_location=self._identity.processing_location,
        )
        if intent is None:
            return TranscriptionStepOutcome.FENCE_CLOSED

        def effect_is_current() -> bool:
            return self._configuration_is_current() and self._jobs.submission_is_current(intent)

        if not effect_is_current():
            return TranscriptionStepOutcome.SUBMISSION_UNCERTAIN
        try:
            reply = self._provider.submit_once(
                filename=source.filename,
                media_type=source.media_type,
                content=content,
                effect_is_current=effect_is_current,
            )
        except (TranscriptionError, TimeoutError, ConnectionError):
            reply = None
        if isinstance(reply, str) and self._configuration_is_current():
            try:
                if self._jobs.record_provider_task_id(intent, provider_task_id=reply):
                    return TranscriptionStepOutcome.SUBMITTED
            except ValueError:
                # A malformed receipt is not permission to repeat the external effect.
                pass
        self._jobs.hold_unknown_reply(intent)
        return TranscriptionStepOutcome.SUBMISSION_UNCERTAIN

    def _read(self, poll: TranscriptionPollLease) -> TranscriptionStepOutcome:
        def read_is_current(task_id: str) -> bool:
            return self._configuration_is_current() and self._jobs.poll_read_is_current(
                poll, task_id
            )

        if not read_is_current(poll.provider_task_id):
            return TranscriptionStepOutcome.FENCE_CLOSED
        try:
            observation = self._provider.read_known_task(
                poll.provider_task_id, read_is_current=read_is_current
            )
        except (TranscriptionError, TimeoutError, ConnectionError):
            observation = None
        if not read_is_current(poll.provider_task_id):
            return TranscriptionStepOutcome.FENCE_CLOSED
        if (
            isinstance(observation, KnownTaskObservation)
            and observation.task_id == poll.provider_task_id
        ):
            fence = TranscriptionResultLease(
                parse_id=poll.parse_id,
                generation=poll.generation,
                provider_key=poll.provider_key,
                provider_task_id=poll.provider_task_id,
                processing_location=poll.processing_location,
            )
            if observation.state is KnownTaskState.READY:
                assert observation.transcript is not None
                result = self._results.apply_result(
                    fence, provider_name=self._identity.provider_name, parsed=observation.transcript
                )
                return (
                    TranscriptionStepOutcome.SUCCEEDED
                    if result
                    else TranscriptionStepOutcome.FENCE_CLOSED
                )
            if observation.state is KnownTaskState.EXPIRED:
                result = self._results.mark_result_expired(
                    fence, provider_name=self._identity.provider_name
                )
                return (
                    TranscriptionStepOutcome.RESULT_EXPIRED
                    if result
                    else TranscriptionStepOutcome.FENCE_CLOSED
                )
        released = self._jobs.finish_poll_attempt(
            poll, retry_after=self._backoff.delay(poll.read_attempt)
        )
        if released is TranscriptionPollRelease.READ_SUSPENDED:
            return TranscriptionStepOutcome.READ_SUSPENDED
        if released is TranscriptionPollRelease.DEFERRED:
            return TranscriptionStepOutcome.READ_DEFERRED
        return TranscriptionStepOutcome.FENCE_CLOSED
