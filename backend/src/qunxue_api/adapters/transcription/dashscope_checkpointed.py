"""Checkpointed DashScope adapter with explicit, single-attempt transports."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass, field
from enum import StrEnum
from hashlib import sha256
from typing import Any
from uuid import uuid4

import httpx

from qunxue_api.adapters.research_agent.web_research import (
    _ensure_public_url,
    _resolve_public_addresses,
)
from qunxue_api.modules.transcription import (
    KnownTaskObservation,
    KnownTaskState,
    ParsedTranscript,
    ProcessingLocation,
    TranscriptionError,
    TranscriptionWorkerIdentity,
    TranscriptSegment,
    valid_transcription_handle,
)

_DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_SCOPE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}")
_UPLOAD_DIR = re.compile(r"[a-zA-Z0-9._-]+(?:/[a-zA-Z0-9._-]+)*")
_MAX_CONTROL_BYTES = 128 * 1024
_MAX_RESULT_BYTES = 8 * 1024 * 1024
_EFFECT_ERRORS = (httpx.HTTPError, OSError)
_EXTENSIONS = {
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/wav": "wav",
    "video/mp4": "mp4",
    "video/webm": "webm",
}


def _https_url(value: str) -> httpx.URL | None:
    if "#" in value or any(ord(char) <= 32 or ord(char) == 127 for char in value):
        return None
    try:
        original = httpx.URL(value)
        url = _ensure_public_url(original)
    except (httpx.InvalidURL, ValueError):
        return None
    if url.scheme != "https" or url.port is not None or original != url:
        return None
    return url


def _public(target: httpx.URL) -> bool:
    # As on the legacy path, outbound transports must independently enforce
    # public egress on connection. A preflight cannot pin a second resolution.
    try:
        return bool(_resolve_public_addresses(target))
    except (ValueError, OSError):
        return False


def _dns_name(value: str) -> bool:
    labels = value.split(".")
    return (
        len(labels) > 1
        and len(value) <= 253
        and not labels[-1].isdigit()
        and all(_DNS_LABEL.fullmatch(label) for label in labels)
    )


@dataclass(frozen=True, slots=True)
class DashScopeCheckpointedConfig:
    """Operator-reviewed non-secret routing identity for the durable worker."""

    endpoint: str
    upload_policy_endpoint: str
    region: str
    deployment_scope: str = field(repr=False)
    model: str
    processing_location: ProcessingLocation
    allowed_upload_hosts: frozenset[str]
    allowed_result_hosts: frozenset[str]

    def __post_init__(self) -> None:
        for name in ("endpoint", "upload_policy_endpoint"):
            configured = getattr(self, name)
            endpoint = _https_url(configured)
            if (
                endpoint is None
                or "?" in configured
                or "#" in configured
                or not _dns_name(endpoint.host)
                or endpoint.raw_path not in (b"/api/v1", b"/api/v1/")
            ):
                raise ValueError("canonical HTTPS DashScope /api/v1 endpoints are required")
            object.__setattr__(self, name, str(endpoint).removesuffix("/"))
        if not _DNS_LABEL.fullmatch(self.region):
            raise ValueError("a canonical DashScope region is required")
        if not _SCOPE.fullmatch(self.deployment_scope):
            raise ValueError("a non-secret deployment/account scope is required")
        if not _SCOPE.fullmatch(self.model) or not self.model.endswith("-filetrans"):
            raise ValueError("a DashScope asynchronous filetrans model is required")
        if self.processing_location is not ProcessingLocation.EXTERNAL:
            raise ValueError("DashScope processing location must be external")
        for hosts in (self.allowed_upload_hosts, self.allowed_result_hosts):
            if (
                not isinstance(hosts, frozenset)
                or not hosts
                or not all(isinstance(host, str) and _dns_name(host) for host in hosts)
            ):
                raise ValueError("reviewed exact DNS names are required for upload and result")

    @property
    def identity(self) -> TranscriptionWorkerIdentity:
        # Bind both egress allowlists too; a configuration change does not adopt old receipts.
        scopes = [
            self.endpoint,
            self.upload_policy_endpoint,
            self.region,
            self.deployment_scope,
            self.model,
            sorted(self.allowed_upload_hosts),
            sorted(self.allowed_result_hosts),
        ]
        digest = sha256(json.dumps(scopes, separators=(",", ":")).encode()).hexdigest()
        return TranscriptionWorkerIdentity(
            f"dashscope:{self.model}",
            f"dashscope-checkpointed:v1:{digest}",
            self.processing_location,
        )


class DashScopeSubmissionState(StrEnum):
    INVALID_SOURCE = "invalid_source"
    LOCAL_FENCE_CLOSED = "local_fence_closed"
    POLICY_UNAVAILABLE = "policy_unavailable"
    UPLOAD_UNCONFIRMED = "upload_unconfirmed"
    SUBMIT_UNCONFIRMED = "submit_unconfirmed"


class DashScopeSubmissionUncertain(TranscriptionError):
    """The parent intent remains uncertain, including when no audio was sent."""

    def __init__(self, state: DashScopeSubmissionState) -> None:
        self.state = state
        super().__init__(f"DashScope submission stopped: {state.value}")


class DashScopeCheckpointedTranscriptionProvider:
    """Injected DashScope port; transports must be trusted and single-attempt.

    No default client, redirects, connection retries, cookie state, or HTTPX client
    logging. Signed upload and result transports never receive the Model Studio key.
    The durable caller owns submit-once across invocations and final CAS after a read.
    """

    def __init__(
        self,
        *,
        config: DashScopeCheckpointedConfig,
        api_key: str,
        api_transport: httpx.BaseTransport,
        upload_transport: httpx.BaseTransport,
        result_transport: httpx.BaseTransport,
        timeout_seconds: float = 180,
    ) -> None:
        if not re.fullmatch(r"[!-~]{1,4096}", api_key):
            raise ValueError("a nonempty ASCII DashScope bearer token is required")
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("a finite positive DashScope timeout is required")
        self._config = config
        self._identity = config.identity
        self._api_key = api_key
        self._api = api_transport
        self._upload = upload_transport
        self._result = result_transport
        self._timeout = httpx.Timeout(timeout_seconds)

    @property
    def identity(self) -> TranscriptionWorkerIdentity:
        return self._identity

    def submit_once(
        self,
        *,
        filename: str,
        media_type: str,
        content: bytes,
        effect_is_current: Callable[[], bool],
    ) -> str:
        """Use one temporary policy/POST pair and accept only the direct ASR receipt."""
        extension = _EXTENSIONS.get(media_type)
        if not filename or not extension or not isinstance(content, bytes) or not content:
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.INVALID_SOURCE)
        policy_request = self._api_request(
            "GET", "uploads", params={"action": "getPolicy", "model": self._config.model}
        )
        if not _public(policy_request.url):
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.POLICY_UNAVAILABLE)
        self._require_current(effect_is_current)
        response = self._json(self._api, policy_request, _MAX_CONTROL_BYTES)
        policy = response.get("data") if response is not None and "code" not in response else None
        form = self._upload_form(
            policy, extension=extension, media_type=media_type, content=content
        )
        if form is None:
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.POLICY_UNAVAILABLE)
        upload, source_url = form
        if not _public(upload.url):
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.POLICY_UNAVAILABLE)
        self._require_current(effect_is_current)
        if not self._post_upload(upload):
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.UPLOAD_UNCONFIRMED)
        submission = self._api_request(
            "POST",
            "services/audio/asr/transcription",
            async_submit=True,
            json={
                "model": self._config.model,
                "input": {"file_urls": [source_url]},
                "parameters": {
                    "channel_id": [0],
                    "language_hints": ["zh"],
                    "diarization_enabled": True,
                },
            },
        )
        if not _public(submission.url):
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.SUBMIT_UNCONFIRMED)
        self._require_current(effect_is_current)
        response = self._json(self._api, submission, _MAX_CONTROL_BYTES)
        receipt = (
            response.get("output") if response is not None and "code" not in response else None
        )
        if (
            not isinstance(receipt, dict)
            or receipt.get("task_status") != "PENDING"
            or not valid_transcription_handle(task_id := receipt.get("task_id"))
        ):
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.SUBMIT_UNCONFIRMED)
        self._require_current(effect_is_current)
        return task_id

    def read_known_task(
        self, task_id: str, *, read_is_current: Callable[[str], bool]
    ) -> KnownTaskObservation | None:
        if not valid_transcription_handle(task_id):
            return None
        unknown = KnownTaskObservation(task_id, KnownTaskState.UNAVAILABLE)
        request = self._api_request("GET", f"tasks/{task_id}")
        if not _public(request.url) or not read_is_current(task_id):
            return None
        response = self._json(self._api, request, _MAX_CONTROL_BYTES)
        if not response or "code" in response:
            return unknown
        output = response.get("output")
        if not isinstance(output, dict) or output.get("task_id") != task_id:
            return unknown
        if output.get("task_status") in ("PENDING", "RUNNING"):
            return KnownTaskObservation(task_id, KnownTaskState.PENDING)
        # An auth/timeout error, missing URL or ambiguous terminal response does
        # not prove expiry. Bounded reads cannot grant another submission.
        if output.get("task_status") != "SUCCEEDED":
            return unknown
        match output.get("results"):
            case [{"subtask_status": "SUCCEEDED", "transcription_url": str(location)}]:
                url = _https_url(location)
            case _:
                return unknown
        if url is None or url.host not in self._config.allowed_result_hosts or not _public(url):
            return unknown
        download = httpx.Request(
            "GET",
            url,
            headers={"Accept-Encoding": "identity"},
            extensions={"timeout": self._timeout.as_dict()},
        )
        if not read_is_current(task_id):
            return None
        body = self._json(self._result, download, _MAX_RESULT_BYTES)
        try:
            parsed = _transcript(body)
        except ValueError:
            return unknown
        return KnownTaskObservation(task_id, KnownTaskState.READY, parsed)

    def _api_request(
        self, method: str, path: str, *, async_submit: bool = False, **kwargs: Any
    ) -> httpx.Request:
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
            "Accept-Encoding": "identity",
        }
        if async_submit:
            headers.update(
                {"X-DashScope-Async": "enable", "X-DashScope-OssResourceResolve": "enable"}
            )
        origin = self._config.upload_policy_endpoint if path == "uploads" else self._config.endpoint
        return httpx.Request(
            method,
            f"{origin}/{path}",
            headers=headers,
            extensions={"timeout": self._timeout.as_dict()},
            **kwargs,
        )

    @staticmethod
    def _json(
        transport: httpx.BaseTransport, request: httpx.Request, limit: int
    ) -> dict[str, Any] | None:
        try:
            with closing(transport.handle_request(request)) as response:
                status = response.status_code
                if (
                    status != 200
                    or response.headers.get("Content-Encoding", "identity").lower() != "identity"
                ):
                    return None
                body = bytearray()
                for chunk in response.iter_bytes():
                    if len(body) + len(chunk) > limit:
                        return None
                    body.extend(chunk)
                value = json.loads(body)
                return value if isinstance(value, dict) else None
        except (*_EFFECT_ERRORS, RecursionError, ValueError):
            return None

    def _upload_form(
        self, policy: object, *, extension: str, media_type: str, content: bytes
    ) -> tuple[httpx.Request, str] | None:
        if (
            not isinstance(policy, dict)
            or policy.get("x_oss_object_acl") != "private"
            or policy.get("x_oss_forbid_overwrite") != "true"
        ):
            return None
        host = policy.get("upload_host")
        if not isinstance(host, str):
            return None
        url = _https_url(host)
        raw_dir = policy.get("upload_dir")
        if (
            url is None
            or url.raw_path != b"/"
            or "?" in host
            or "#" in host
            or url.host not in self._config.allowed_upload_hosts
            or not isinstance(raw_dir, str)
            or len(raw_dir) > 512
        ):
            return None
        directory = raw_dir.removesuffix("/")
        if not _UPLOAD_DIR.fullmatch(directory) or {".", ".."}.intersection(directory.split("/")):
            return None
        raw_max = policy.get("max_file_size_mb")
        if isinstance(raw_max, str) and re.fullmatch(r"[1-9][0-9]{0,8}", raw_max):
            raw_max = int(raw_max)
        if type(raw_max) is not int or raw_max < 1 or len(content) > raw_max * 1_000_000:
            return None
        data: dict[str, str] = {}
        for local_key, policy_key in (
            ("OSSAccessKeyId", "oss_access_key_id"),
            ("policy", "policy"),
            ("Signature", "signature"),
        ):
            value = policy.get(policy_key)
            if not isinstance(value, str) or not re.fullmatch(r"[!-~]{1,16384}", value):
                return None
            data[local_key] = value
        # The original user filename may contain identifying information. It is never sent.
        opaque_name = f"{uuid4().hex}.{extension}"
        key = f"{directory}/{opaque_name}"
        data.update(
            {
                "key": key,
                "x-oss-object-acl": "private",
                "x-oss-forbid-overwrite": "true",
                "success_action_status": "200",
            }
        )
        return (
            httpx.Request(
                "POST",
                url,
                data=data,
                files={"file": (opaque_name, content, media_type)},
                extensions={"timeout": self._timeout.as_dict()},
            ),
            f"oss://{key}",
        )

    def _post_upload(self, request: httpx.Request) -> bool:
        try:
            with closing(self._upload.handle_request(request)) as response:
                return response.status_code == 200
        except _EFFECT_ERRORS:
            return False

    @staticmethod
    def _require_current(effect_is_current: Callable[[], bool]) -> None:
        if not effect_is_current():
            raise DashScopeSubmissionUncertain(DashScopeSubmissionState.LOCAL_FENCE_CLOSED)


def _transcript(body: dict[str, Any] | None) -> ParsedTranscript:
    tracks = body.get("transcripts") if body and "code" not in body else None
    if not isinstance(tracks, list):
        raise ValueError("missing transcripts")
    segments: list[TranscriptSegment] = []
    for track in tracks:
        sentences = track.get("sentences") if isinstance(track, dict) else None
        if not isinstance(sentences, list):
            raise ValueError("invalid sentences")
        for row in sentences:
            if (
                not isinstance(row, dict)
                or type(start := row.get("begin_time")) is not int
                or type(end := row.get("end_time")) is not int
                or end > 2**53 - 1
                or not isinstance(text := row.get("text"), str)
                or type(speaker := row.get("speaker_id")) not in (type(None), str, int)
            ):
                raise ValueError("invalid sentence")
            name = str(speaker).strip() if speaker is not None else ""
            if name.isdecimal():
                name = f"{int(name):02d}"
            text.encode("utf-8")
            name.encode("utf-8")
            segments.append(
                TranscriptSegment(
                    len(segments), text.strip(), start, end, f"SPEAKER_{name}" if name else None
                )
            )
    return ParsedTranscript("dashscope_filetrans", tuple(segments))
