"""Explicit, isolated HTTP transports. No live DNS, credentials, cloud or media."""

from dataclasses import replace

import httpx
import pytest
from test_transcription_api import _wav_sample

from qunxue_api.adapters.transcription import dashscope_checkpointed as vendor
from qunxue_api.modules.transcription import KnownTaskState, ProcessingLocation

CONFIG = vendor.DashScopeCheckpointedConfig(
    endpoint="https://model.example.invalid/api/v1",
    upload_policy_endpoint="https://policy.example.invalid/api/v1",
    region="fixture",
    deployment_scope="isolated-test-run",
    model="test-filetrans",
    processing_location=ProcessingLocation.EXTERNAL,
    allowed_upload_hosts=frozenset({"upload.example.invalid"}),
    allowed_result_hosts=frozenset({"result.example.invalid"}),
)
SECRET = "fixture-only"
HANDLE = "test-receipt"


@pytest.fixture
def transport(monkeypatch):
    monkeypatch.setattr(vendor, "_resolve_public_addresses", lambda _: ("203.0.113.10",))
    tape = []
    result = {"begin_time": 0, "end_time": 60, "speaker_id": 0, "text": "合成。"}
    state = {
        "task_id": HANDLE,
        "task_status": "SUCCEEDED",
        "results": [
            {
                "subtask_status": "SUCCEEDED",
                "transcription_url": "https://result.example.invalid/data?token=fake-signed-query",
            }
        ],
    }
    policy = {
        "upload_host": "https://upload.example.invalid",
        "upload_dir": "fixture/today/",
        "max_file_size_mb": 1,
        "oss_access_key_id": "fixture-id",
        "signature": "fixture-signature",
        "policy": "fixture-policy",
        "x_oss_object_acl": "private",
        "x_oss_forbid_overwrite": "true",
    }

    def api(request):
        assert request.headers["authorization"] == f"Bearer {SECRET}"
        if request.url.host == "policy.example.invalid":
            tape.append("policy")
            return httpx.Response(200, json={"data": policy})
        assert request.url.host == "model.example.invalid"
        if request.method == "POST":
            tape.append("submit")
            assert b"identifying" not in request.content
            return httpx.Response(
                200, json={"output": {"task_id": HANDLE, "task_status": "PENDING"}}
            )
        assert request.url.path == "/api/v1/tasks/" + HANDLE
        tape.append("read")
        return httpx.Response(200, json={"output": state})

    def storage(request):
        assert "authorization" not in request.headers and "cookie" not in request.headers
        if request.method == "POST":
            assert request.url.host == "upload.example.invalid"
            assert b"identifying" not in request.content and SECRET.encode() not in request.content
            assert _wav_sample() in request.content
            tape.append("upload")
            return httpx.Response(200, headers={"Set-Cookie": "no=reuse"})
        tape.append("result")
        assert request.url.host == "result.example.invalid"
        return httpx.Response(200, json={"transcripts": [{"sentences": [result]}]})

    provider = vendor.DashScopeCheckpointedTranscriptionProvider(
        config=CONFIG,
        api_key=SECRET,
        api_transport=httpx.MockTransport(api),
        upload_transport=httpx.MockTransport(storage),
        result_transport=httpx.MockTransport(storage),
    )
    return provider, tape, policy, state, result


def _submit(provider, check):
    return provider.submit_once(
        filename="identifying.wav",
        media_type="audio/wav",
        content=_wav_sample(),
        effect_is_current=check,
    )


def test_only_the_exact_provider_receipt_can_resume_without_reupload(transport, caplog):
    provider, tape, _, _, _ = transport
    caplog.set_level("INFO", logger="httpx")
    handle = _submit(provider, lambda: True)
    assert handle == HANDLE
    assert provider.identity != replace(CONFIG, deployment_scope="other").identity
    receipt = provider.read_known_task(handle, read_is_current=lambda key: key == HANDLE)
    assert receipt.state == KnownTaskState.READY
    [segment] = receipt.transcript.segments
    assert (segment.text, segment.speaker, segment.end_ms) == ("合成。", "SPEAKER_00", 60)
    assert tape == ["policy", "upload", "submit", "read", "result"]
    assert "fake-signed-query" not in caplog.text and SECRET not in caplog.text


@pytest.mark.parametrize("stage", [0, 1, 2, 3])
def test_each_effect_and_binding_requires_an_active_lease(transport, stage):
    provider, tape, _, _, _ = transport
    with pytest.raises(vendor.DashScopeSubmissionUncertain):
        _submit(provider, lambda: len(tape) < stage)
    assert tape == ["policy", "upload", "submit"][:stage]


def test_reject_changed_host_and_private_destination_before_upload(transport, monkeypatch):
    provider, tape, policy, _, _ = transport
    allowed = policy["upload_host"]
    policy["upload_host"] = "https://other.example.invalid"
    with pytest.raises(vendor.DashScopeSubmissionUncertain):
        _submit(provider, lambda: True)
    policy["upload_host"] = allowed

    def resolve(target):
        if target.host in CONFIG.allowed_upload_hosts:
            raise ValueError("private result")
        return ("203.0.113.10",)

    monkeypatch.setattr(vendor, "_resolve_public_addresses", resolve)
    with pytest.raises(vendor.DashScopeSubmissionUncertain):
        _submit(provider, lambda: True)
    assert tape == ["policy", "policy"]


def test_uncertain_download_never_infers_expiry_or_parses_partial_output(transport):
    provider, tape, _, state, sentence = transport
    assert provider.read_known_task(HANDLE, read_is_current=lambda _: not tape) is None
    state["task_id"] = "wrong"
    assert (
        provider.read_known_task(HANDLE, read_is_current=lambda _: True).state
        == KnownTaskState.UNAVAILABLE
    )
    state["task_id"] = HANDLE
    sentence["end_time"] = True
    assert (
        provider.read_known_task(HANDLE, read_is_current=lambda _: True).state
        == KnownTaskState.UNAVAILABLE
    )
    state["results"][0]["transcription_url"] = "https://other.example.invalid/audio"
    assert (
        provider.read_known_task(HANDLE, read_is_current=lambda _: True).state
        == KnownTaskState.UNAVAILABLE
    )
    assert tape == ["read", "read", "read", "result", "read"]
