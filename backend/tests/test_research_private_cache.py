from uuid import uuid4

import pytest
from test_agent_memory import register
from test_private_response_cache import assert_private


def test_research_task_and_material_responses_are_private(plain_client):
    client = plain_client
    denied = client.get("/api/research-tasks")
    assert denied.status_code == 401
    assert_private(denied)
    register(client)
    created = client.post(
        "/api/research-tasks", headers={"Idempotency-Key": str(uuid4())},
        json={"entry_type": "direct_input", "project_title": "合成私人课题"},
    )
    assert created.status_code == 201
    assert_private(created)
    path = f"/api/research-tasks/{created.json()['task_id']}"
    for url in ["/api/research-tasks", path, f"{path}/navigation"]:
        response = client.get(url, headers={"Origin": "http://localhost:5173"})
        assert response.status_code == 200, response.text
        assert_private(response)
        assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    # These legacy contracts are still stubs; cache policy must not turn them into success.
    for url in [f"{path}/trace", f"{path}/export"]:
        unavailable = client.get(url)
        assert unavailable.status_code == 501
        assert_private(unavailable)

    invalid = client.get("/api/research-tasks/not-a-uuid")
    assert invalid.status_code == 422
    assert_private(invalid)
    conflict = client.patch(
        path, headers={"Idempotency-Key": str(uuid4())},
        json={"expected_version": 999, "project_title": "不应写入的标题"},
    )
    assert conflict.status_code == 409
    assert_private(conflict)

    content = "合成访谈：受访者描述社区参与经历。".encode()
    uploaded = client.post(
        f"{path}/materials", headers={"Idempotency-Key": str(uuid4())},
        files={"file": ("synthetic.txt", content, "text/plain")},
    )
    assert uploaded.status_code == 201, uploaded.text
    assert_private(uploaded)
    material_path = f"{path}/materials/{uploaded.json()['material_id']}"
    detail = client.get(material_path)
    assert detail.status_code == 200
    assert_private(detail)
    segment = detail.json()["segments"][0]
    for url in [f"{path}/materials", f"{material_path}/segments/{segment['segment_id']}",
                f"{path}/materials/search?q=社区"]:
        response = client.get(url)
        assert response.status_code == 200, response.text
        assert_private(response)

    owner_cookies = dict(client.cookies)
    client.cookies.clear()
    register(client)
    for url in [path, f"{path}/materials", material_path, f"{material_path}/content"]:
        denied = client.get(url)
        assert denied.status_code == 404
        assert_private(denied)
        assert "合成私人课题" not in denied.text and "受访者描述" not in denied.text

    client.cookies.clear()
    client.cookies.update(owner_cookies)
    deleted = client.delete(material_path, headers={"Idempotency-Key": str(uuid4())})
    assert deleted.status_code == 204 and deleted.content == b""
    assert_private(deleted)
    missing = client.get(f"{material_path}/content")
    assert missing.status_code == 404
    assert_private(missing)
    assert content not in missing.content


@pytest.mark.parametrize("filename,media_type,content", [
    ("synthetic.txt", "text/plain", b"synthetic-private-interview"),
    # Media storage accepts bytes without decoding; this is not a playable audio fixture.
    ("synthetic.mp3", "audio/mpeg", b"ID3synthetic-private-audio"),
])
def test_private_original_files_preserve_full_and_range_reads(
    plain_client, filename, media_type, content,
):
    client = plain_client
    register(client)
    created = client.post(
        "/api/research-tasks", headers={"Idempotency-Key": str(uuid4())},
        json={"entry_type": "direct_input"},
    )
    assert created.status_code == 201
    path = f"/api/research-tasks/{created.json()['task_id']}/materials"
    uploaded = client.post(
        path, headers={"Idempotency-Key": str(uuid4())},
        files={"file": (filename, content, media_type)},
    )
    assert uploaded.status_code == 201, uploaded.text
    material_id = uploaded.json()["material_id"]
    path = f"{path}/{material_id}/content"
    for range_header, status, expected, content_range in [
        (None, 200, content, None),
        ("bytes=0-4", 206, content[:5], f"bytes 0-4/{len(content)}"),
        ("bytes=-3", 206, content[-3:],
         f"bytes {len(content) - 3}-{len(content) - 1}/{len(content)}"),
        ("bytes=999-", 416, b"", f"bytes */{len(content)}"),
    ]:
        response = client.get(path, headers={"Range": range_header} if range_header else {})
        assert response.status_code == status
        assert response.content == expected
        assert_private(response)
        assert response.headers["Accept-Ranges"] == "bytes"
        assert response.headers["Content-Disposition"] == f'inline; filename="{material_id}"'
        assert response.headers.get("Content-Range") == content_range
        if status != 416:
            assert response.headers["Content-Type"].startswith(media_type)
