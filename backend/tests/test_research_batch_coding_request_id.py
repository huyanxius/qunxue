"""The batch route shares server request IDs without changing its public outcomes."""

from io import BytesIO
from uuid import UUID, uuid4
from wave import open as open_wave

from fastapi.testclient import TestClient
from test_research_analysis_api import _authenticate, _task
from test_research_batch_coding_commit_boundary import _counts, _fixture, _headers

from qunxue_api.api.contracts.common import ErrorResponse


def _uploaded_wave(client: TestClient, task: str) -> str:
    buffer = BytesIO()
    with open_wave(buffer, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(bytes(1600))
    response = client.post(
        f"/api/research-tasks/{task}/materials",
        headers=_headers(),
        data={"material_kind": "other", "defer_processing": "true"},
        files={"file": ("合成录音.wav", buffer.getvalue(), "audio/wav")},
    )
    assert response.status_code == 201
    row = response.json()
    assert row["task_id"] == task
    assert row["status"] == "uploaded" and row["parse_version"] is None
    return row["material_id"]


def test_batch_direct_errors_share_the_server_request_id(plain_client: TestClient) -> None:
    owner = plain_client
    task, text_material, path, db = _fixture(owner)
    path_to_audio = f"/api/research-tasks/{task}/materials/"
    audio = _uploaded_wave(owner, task)
    stored = owner.get(path_to_audio + audio)
    assert stored.status_code == 200 and stored.json()["parse_version"] is None
    with TestClient(owner.app) as peer:
        _authenticate(peer)
        peer_task = _task(peer)
        foreign_audio = _uploaded_wave(peer, peer_task)

    start_key = _headers()
    params = {"material_id": text_material}
    start = owner.post(path, params=params, headers=start_key)
    assert start.status_code == 201
    receipt = start.json()
    assert receipt["status"] == "completed" and receipt["processed_segments"] == 2
    assert owner.post(path, params=params, headers=start_key).json() == receipt
    assert owner.get(f"{path}/{receipt['run_id']}").json() == receipt
    assert _counts(db, task) == (1, 2, 2, 4)

    missing_run = f"{path}/{uuid4()}"
    fake_request_id = str(uuid4())
    audio_key = _headers()
    material_code, material_message = "research_material_not_found", "材料不存在或尚未完成解析。"
    run_message = "批量编码批次不存在。"
    replies = [
        (
            owner.post(
                path,
                params={"material_id": audio},
                headers={
                    **audio_key,
                    "X-Request-ID": fake_request_id,
                },
            ),
            404,
            material_code,
            material_message,
        ),
        (
            owner.post(path, params={"material_id": audio}, headers=audio_key),
            404,
            material_code,
            material_message,
        ),
        (
            owner.post(path, params={"material_id": str(uuid4())}, headers=_headers()),
            404,
            material_code,
            material_message,
        ),
        (
            owner.post(path, params={"material_id": foreign_audio}, headers=_headers()),
            404,
            material_code,
            material_message,
        ),
        (owner.get(missing_run), 404, "not_found", run_message),
        (owner.post(f"{missing_run}/retry", headers=_headers()), 404, "not_found", run_message),
        (
            owner.post(f"{path}/{receipt['run_id']}/retry", headers=_headers()),
            422,
            "validation_error",
            "only failed batches can be retried",
        ),
    ]
    matches: list[bool] = []
    ids: set[str] = set()
    for response, status, code, message in replies:
        assert response.status_code == status
        response_id = response.headers["X-Request-ID"]
        payload = response.json()
        err = ErrorResponse.model_validate(payload).error
        assert UUID(response_id).version == UUID(err.trace_id).version == 4
        assert fake_request_id != response_id and fake_request_id != err.trace_id
        assert response_id not in ids and "Retry-After" not in response.headers
        ids.add(response_id)
        assert payload == {"error": {"code": code, "message": message, "trace_id": err.trace_id}}
        matches.append(err.trace_id == response_id)

    with TestClient(owner.app) as anonymous:
        assert anonymous.get(f"{path}/{receipt['run_id']}").status_code == 401
    invalid = owner.get(f"{path}/not-a-run-uuid")
    assert invalid.status_code == 422
    wrong_method = owner.delete(f"{path}/{receipt['run_id']}")
    assert wrong_method.status_code == 405 and wrong_method.headers["Allow"] == "GET"
    assert owner.get(f"{path}/{receipt['run_id']}").json() == receipt
    assert _counts(db, task) == (1, 2, 2, 4)
    assert matches == [True] * len(replies)
