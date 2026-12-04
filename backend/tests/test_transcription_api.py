import json
from collections.abc import Iterator
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4
from wave import open as open_wave

from fastapi.testclient import TestClient
from pydantic import TypeAdapter
from sqlalchemy import event
from sqlalchemy.engine import Engine

from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.api.contracts.transcription import (
    TranscriptCorrectionConflictResponse,
    TranscriptImportErrorResponse,
)


def _authenticate(client: TestClient) -> None:
    response = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": str(uuid4())},
        json={"email": f"{uuid4()}@example.com", "password": "research-passphrase"},
    )
    assert response.status_code == 201


def _task(client: TestClient) -> str:
    response = client.post(
        "/api/research-tasks",
        headers={"Idempotency-Key": str(uuid4())},
        json={"entry_type": "direct_input"},
    )
    assert response.status_code == 201
    return response.json()["task_id"]


def _wav_sample() -> bytes:
    output = BytesIO()
    with open_wave(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8_000)
        audio.writeframes(b"\x00\x00" * 800)
    return output.getvalue()


def _upload_media(client: TestClient, task_id: str) -> dict[str, object]:
    response = client.post(
        f"/api/research-tasks/{task_id}/materials",
        headers={"Idempotency-Key": str(uuid4())},
        data={"material_kind": "interview_transcript"},
        files={"file": ("真实访谈.wav", _wav_sample(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()


def test_media_original_survives_when_automatic_transcription_is_unavailable(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material = _upload_media(client, task_id)

    assert material["status"] == "uploaded"
    assert material["material_format"] == "wav"
    assert material["parse_id"] is None

    original = client.get(
        f"/api/research-tasks/{task_id}/materials/{material['material_id']}/content"
    )
    assert original.status_code == 200
    assert original.headers["content-type"] == "audio/wav"
    assert original.content == _wav_sample()

    ranged = client.get(
        f"/api/research-tasks/{task_id}/materials/{material['material_id']}/content",
        headers={"Range": "bytes=10-19"},
    )
    assert ranged.status_code == 206
    assert ranged.content == _wav_sample()[10:20]
    assert ranged.headers["accept-ranges"] == "bytes"
    assert ranged.headers["content-range"] == f"bytes 10-19/{len(_wav_sample())}"

    workspace = client.get(
        f"/api/research-tasks/{task_id}/materials/{material['material_id']}/transcription"
    )
    assert workspace.status_code == 200
    assert workspace.json()["status"] == "unavailable"
    assert workspace.json()["automatic_available"] is False
    assert workspace.json()["current_version"] is None


def test_import_edit_and_historical_material_citation_keep_timecodes(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material = _upload_media(client, task_id)
    material_id = material["material_id"]

    imported = client.post(
        f"/api/research-tasks/{task_id}/materials/{material_id}/transcription/imports",
        headers={"Idempotency-Key": str(uuid4())},
        files={
            "file": (
                "真实访谈.srt",
                (
                    "1\n00:00:01,250 --> 00:00:03,800\n主持人：请先介绍一下自己。\n\n"
                    "2\n00:00:04,100 --> 00:00:06,900\n受访者：我在这里住了十年。\n"
                ).encode(),
                "application/x-subrip",
            )
        },
    )

    assert imported.status_code == 201
    first = imported.json()
    assert first["version"] == 1
    assert first["source"] == "imported"
    assert first["segments"][0] == {
        "segment_id": first["segments"][0]["segment_id"],
        "ordinal": 0,
        "speaker": "主持人",
        "start_ms": 1_250,
        "end_ms": 3_800,
        "text": "请先介绍一下自己。",
    }

    revised_segments = [dict(item) for item in first["segments"]]
    revised_segments[0]["speaker"] = "访谈员"
    revised_segments[0]["text"] = "请先简单介绍一下自己。"
    revised = client.post(
        f"/api/research-tasks/{task_id}/materials/{material_id}/transcription/versions",
        headers={"Idempotency-Key": str(uuid4())},
        json={"base_version_id": first["version_id"], "segments": revised_segments},
    )

    assert revised.status_code == 201
    assert revised.json()["version"] == 2
    assert revised.json()["source"] == "manual_correction"
    assert revised.json()["segments"][0]["speaker"] == "访谈员"

    historical = client.get(
        f"/api/research-tasks/{task_id}/materials/{material_id}",
        params={"parse_id": first["version_id"]},
    )
    assert historical.status_code == 200
    assert historical.json()["segments"][0]["text"] == "请先介绍一下自己。"
    assert historical.json()["segments"][0]["locator"] == {
        "page": None,
        "section_path": [],
        "paragraph": None,
        "line_start": None,
        "line_end": None,
        "char_start": None,
        "char_end": None,
        "block_index": 0,
        "time_start_ms": 1_250,
        "time_end_ms": 3_800,
        "speaker": "主持人",
    }

    workspace = client.get(
        f"/api/research-tasks/{task_id}/materials/{material_id}/transcription"
    ).json()
    assert [item["version"] for item in workspace["versions"]] == [2, 1]
    assert workspace["current_version"]["version_id"] == revised.json()["version_id"]


@contextmanager
def _mutations(engine: Engine) -> Iterator[list[str]]:
    writes: list[str] = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        verb = statement.lstrip().split(maxsplit=1)[0].upper()
        if verb in {"INSERT", "UPDATE", "DELETE", "REPLACE"}:
            writes.append(verb)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        yield writes
    finally:
        event.remove(engine, "before_cursor_execute", capture)


def test_import_and_correction_failures_match_public_contract_without_writing(
    plain_client: TestClient,
) -> None:
    client = plain_client
    _authenticate(client)
    task_id = _task(client)
    material = _upload_media(client, task_id)
    material_route = f"/api/research-tasks/{task_id}/materials/{material['material_id']}"
    workspace_route = f"{material_route}/transcription"
    engine = client.app.state.database.engine
    private_marker = "synthetic-filename-not-in-error"

    with _mutations(engine) as import_writes:
        invalid_import = client.post(
            f"{workspace_route}/imports",
            headers={"Idempotency-Key": str(uuid4())},
            files={"file": (f"{private_marker}.srt", b"", "application/x-subrip")},
        )
    assert import_writes == []
    assert invalid_import.status_code == 422
    assert (
        TranscriptImportErrorResponse.model_validate(invalid_import.json()).error.code
        == "invalid_transcript_import"
    )
    assert invalid_import.json()["error"] == {
        "code": "invalid_transcript_import",
        "message": "转录稿为空或超过 10 MB。",
        "trace_id": invalid_import.headers["X-Request-ID"],
    }
    assert UUID(invalid_import.headers["X-Request-ID"]).version == 4
    assert private_marker not in invalid_import.text
    assert "Retry-After" not in invalid_import.headers
    assert client.get(workspace_route).json()["versions"] == []

    imported = client.post(
        f"{workspace_route}/imports",
        headers={"Idempotency-Key": str(uuid4())},
        files={
            "file": (
                "已有转录稿.srt",
                b"1\n00:00:00,000 --> 00:00:00,080\nA: Original text.\n",
                "application/x-subrip",
            )
        },
    )
    assert imported.status_code == 201
    previous = imported.json()
    other_tab = TestClient(client.app)
    other_tab.cookies.update(client.cookies)
    try:
        assert other_tab.get(workspace_route).json()["current_version"] == previous
        corrected = client.post(
            f"{workspace_route}/versions",
            headers={"Idempotency-Key": str(uuid4())},
            json={
                "base_version_id": previous["version_id"],
                "segments": [
                    {**segment, "text": "Committed in the first tab."}
                    for segment in previous["segments"]
                ],
            },
        )
        assert corrected.status_code == 201
        with _mutations(engine) as correction_writes:
            obsolete = other_tab.post(
                f"{workspace_route}/versions",
                headers={"Idempotency-Key": str(uuid4())},
                json={
                    "base_version_id": previous["version_id"],
                    "segments": [
                        {**segment, "text": private_marker} for segment in previous["segments"]
                    ],
                },
            )
    finally:
        other_tab.close()

    assert correction_writes == []
    assert obsolete.status_code == 409
    assert (
        TranscriptCorrectionConflictResponse.model_validate(obsolete.json()).error.code
        == "transcript_version_conflict"
    )
    assert obsolete.json()["error"] == {
        "code": "transcript_version_conflict",
        "message": "transcript was updated from another version",
        "trace_id": obsolete.headers["X-Request-ID"],
    }
    assert UUID(obsolete.headers["X-Request-ID"]).version == 4
    assert invalid_import.headers["X-Request-ID"] != obsolete.headers["X-Request-ID"]
    assert private_marker not in obsolete.text
    assert "Retry-After" not in obsolete.headers
    snapshot = client.get(workspace_route).json()
    assert [item["version"] for item in snapshot["versions"]] == [2, 1]
    assert snapshot["current_version"] == corrected.json()
    assert snapshot["versions"][1]["segments"] == previous["segments"]
    assert client.get(f"{material_route}/content").content == _wav_sample()

    # Parser-level 422 uses the pre-existing shared mapper. Keep it accepted
    # by the union, without freezing its current trace behavior as a contract.
    framework_error = client.post(
        f"{workspace_route}/imports",
        headers={"Idempotency-Key": str(uuid4())},
        json={"file": private_marker},
    )
    import_body = TypeAdapter(ErrorResponse | TranscriptImportErrorResponse)
    assert framework_error.status_code == 422
    assert import_body.validate_python(framework_error.json()).error.code == "validation_error"
    assert (
        import_body.validate_python(invalid_import.json()).error.code == "invalid_transcript_import"
    )
    assert private_marker not in framework_error.text

    schema_path = "/api/research-tasks/{task_id}/materials/{material_id}/transcription"
    exported = json.loads((Path(__file__).parents[1] / "openapi.json").read_text())
    for schema in [client.app.openapi(), exported]:
        response = schema["paths"][f"{schema_path}/imports"]["post"]["responses"]["422"]
        assert response["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
        alternatives = response["content"]["application/json"]["schema"]["anyOf"]
        assert {item["$ref"] for item in alternatives} == {
            "#/components/schemas/ErrorResponse",
            "#/components/schemas/TranscriptImportErrorResponse",
        }
        conflict = schema["paths"][f"{schema_path}/versions"]["post"]["responses"]["409"]
        assert conflict["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
        assert conflict["content"]["application/json"]["schema"]["$ref"] == (
            "#/components/schemas/TranscriptCorrectionConflictResponse"
        )
