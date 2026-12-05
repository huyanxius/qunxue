from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from qunxue_api.api.routes import research_materials


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _collect_material_errors(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> dict[str, tuple[int, dict, str]]:
    assert client.post(
        "/api/session/register",
        headers=_key(),
        json={"email": "material-correlation@example.test", "password": "fixture-passphrase"},
    ).status_code == 201
    task = client.post(
        "/api/research-tasks", headers=_key(), json={"entry_type": "direct_input"}
    )
    assert task.status_code == 201
    path = f"/api/research-tasks/{task.json()['task_id']}/materials"
    text = "两段虚构访谈。\n\n第二段只是测试内容。".encode()
    upload_key = _key()

    def upload(filename: str, data: bytes, media_type: str, key: dict[str, str] | None = None):
        return client.post(
            path, headers=key or _key(), files={"file": (filename, data, media_type)}
        )

    first = upload("fixture-a.txt", text, "text/plain", upload_key)
    second = upload("fixture-b.txt", text, "text/plain")
    assert first.status_code == second.status_code == 201
    a, b = (f"{path}/{response.json()['material_id']}" for response in (first, second))
    absent = f"{path}/{uuid4()}"
    idempotency = _key()
    assert client.post(f"{a}/reparse", headers=idempotency).status_code == 200

    errors = {}

    def capture(name: str, response: Response, status: int, code: str, message: str) -> None:
        assert response.status_code == status
        assert response.headers["content-type"] == "application/json"
        assert set(response.json()) == {"error"}
        error = response.json()["error"]
        assert set(error) == {"trace_id", "code", "message"}
        assert {"code": error["code"], "message": error["message"]} == {
            "code": code,
            "message": message,
        }, name
        errors[name] = (response.status_code, error, response.headers["x-request-id"])

    # Reach the real bounded read path without allocating a 25 MB fixture.
    with monkeypatch.context() as cap:
        cap.setattr(research_materials, "MAX_DOCUMENT_BYTES", 1024 * 1024)
        capture(
            "upload size", upload("large.txt", b"x" * (1024 * 1024 + 1), "text/plain"),
            413, "research_material_too_large", "单份研究材料不能超过 1 MB。",
        )
    capture(
        "empty upload", upload("empty.txt", b"", "text/plain"),
        422, "no_extractable_text", "材料为空，无法解析。",
    )
    capture(
        "unsupported upload", upload("fixture.png", b"fixture", "image/png"),
        422, "unsupported_material_format",
        "仅支持 PDF、DOCX、TXT、Markdown、MP3、M4A、WAV、MP4 和 WebM。",
    )
    capture(
        "parser rejection", upload("invalid.txt", b"\xff", "text/plain"),
        422, "no_extractable_text", "文件不是有效的 UTF-8 文本。",
    )
    capture(
        "upload replay conflict",
        upload("fixture-a.txt", b"another text", "text/plain", upload_key),
        409, "research_material_idempotency_conflict",
        "idempotency key was already used for different material",
    )
    capture(
        "list cursor", client.get(path, params={"pagination": "keyset-v1", "cursor": "bad"}),
        422, "validation_error", "Invalid material pagination. Refresh the list.",
    )
    for name, response in (
        ("missing original", client.get(f"{absent}/content")),
        ("missing detail", client.get(absent)),
        ("missing reparse", client.post(f"{absent}/reparse", headers=_key())),
        ("missing delete", client.delete(absent, headers=_key())),
    ):
        capture(name, response, 404, "research_material_not_found", "研究材料不存在或无权访问。")
    capture(
        "missing parse", client.get(a, params={"parse_id": str(uuid4())}),
        404, "research_material_not_found", "原文解析版本不存在或无权访问。",
    )
    capture(
        "missing segment", client.get(f"{a}/segments/missing"),
        404, "research_material_not_found", "原文片段不存在或无权访问。",
    )
    capture(
        "reparse replay conflict", client.post(f"{b}/reparse", headers=idempotency),
        409, "research_material_idempotency_conflict",
        "idempotency key was already used to reparse another material",
    )
    delete_key = _key()
    assert client.delete(a, headers=delete_key).status_code == 204
    assert client.delete(a, headers=delete_key).status_code == 204
    capture(
        "delete replay conflict", client.delete(b, headers=delete_key),
        409, "research_material_idempotency_conflict",
        "idempotency key was already used to delete another material",
    )

    detail = client.get(b)
    assert detail.status_code == 200
    assert detail.json()["parse_version"] == 1
    for value, status, content, content_range in (
        ("bytes=0-2", 206, text[:3], f"bytes 0-2/{len(text)}"),
        (f"bytes={len(text)}-", 416, b"", f"bytes */{len(text)}"),
    ):
        result = client.get(f"{b}/content", headers={"Range": value})
        assert (result.status_code, result.content) == (status, content)
        assert result.headers["content-range"] == content_range
        assert result.headers["accept-ranges"] == "bytes"
    return errors


def test_material_business_errors_share_their_server_request_id(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    errors = _collect_material_errors(unstarted_client, monkeypatch)
    headers = {UUID(header) for _, _, header in errors.values()}
    assert len(headers) == len(errors)
    mismatches = {
        name for name, (_, error, header) in errors.items() if error["trace_id"] != header
    }
    assert not mismatches
