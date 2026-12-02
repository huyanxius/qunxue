from io import BytesIO
from uuid import UUID
from zipfile import ZipFile

from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.api.routes import research_exchange as exchange_routes
from qunxue_api.modules.research_exchange import QdpxProject, export_qdpx

_SHAREABLE_REQUEST_ID = "17f9a913-a1a8-42f2-bdd9-68447d3bd024"
_NAME = "local interview notes.qdpx"
_ORIGIN = "http://localhost:5173"


def test_qdpx_preview_errors_share_the_server_request_id(plain_client, monkeypatch):
    client = plain_client
    registered = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": "r24-register-1"},
        json={"email": "preview-r24@example.com", "password": "research-passphrase"},
    )
    assert registered.status_code == 201
    created = client.post(
        "/api/research-tasks",
        headers={"Idempotency-Key": "r24-task-1"},
        json={"entry_mode": "existing_research", "project_title": "QDPX 合成预览"},
    )
    assert created.status_code == 201
    task = created.json()
    path = f"/api/research-tasks/{task['task_id']}/exchange/qdpx-preview"
    project = QdpxProject(project_id=None, name="完整合成文件", origin="fixture")
    exported = export_qdpx(project).payload
    request_ids: set[str] = set()

    def preview(key: str, data: bytes | None):
        response = client.post(
            path,
            headers={
                "Idempotency-Key": key,
                "X-Request-ID": _SHAREABLE_REQUEST_ID,
                "Origin": _ORIGIN,
            },
            files={"file": (_NAME, data, "application/vnd.qdpx")} if data is not None else None,
        )
        identifier = response.headers["X-Request-ID"]
        assert UUID(identifier).version == 4
        assert identifier != _SHAREABLE_REQUEST_ID and identifier not in request_ids
        request_ids.add(identifier)
        exposed = set(response.headers["Access-Control-Expose-Headers"].lower().split(", "))
        assert {"x-request-id", "retry-after"} <= exposed
        return response

    valid = preview("r24-valid-preview", exported)
    assert valid.status_code == 200
    assert valid.json()["project"]["name"] == project.name
    assert valid.json()["valid"] is True
    assert valid.json()["restored"] is False
    assert valid.json()["validation_scope"] == "official-xsd"
    failures = [
        (preview("r24-empty-preview", b""), 422, "validation_error", "QDPX 文件为空。"),
        (
            preview("r24-truncated-preview", exported[:-30]),
            422,
            "validation_error",
            "这份 QDPX 文件无法读取。请重新导出完整的 .qdpx 文件后再上传。",
        ),
        (
            preview("r24-valid-preview", exported),
            409,
            "idempotency_conflict",
            "exchange request key was already used; use the recorded exchange ID",
        ),
    ]
    with monkeypatch.context() as fixture:
        # Use the real limit branch without uploading a large file.
        fixture.setattr(exchange_routes, "MAX_QDPX_PREVIEW_BYTES", 16)
        failures.append(
            (
                preview("r24-over-budget", exported),
                413,
                "validation_error",
                "QDPX 预览文件不能超过 100 MB。",
            )
        )

    correlated = []
    for response, status, code, _ in failures:
        assert response.status_code == status
        body = response.json()
        assert set(body) == {"error"}
        assert set(body["error"]) == {"code", "message", "trace_id"}
        detail = ErrorResponse.model_validate(body).error
        assert detail.code.value == code
        correlated.append(detail.trace_id == response.headers["X-Request-ID"])
    assert correlated == [True, True, True, True]
    for response, _, _, message in failures:
        assert response.json()["error"]["message"] == message
        assert _NAME not in response.text

    # A normal ZIP selected by mistake keeps its existing distinct diagnostic.
    ordinary_zip = BytesIO()
    with ZipFile(ordinary_zip, "w") as archive:
        archive.writestr("notes.txt", "ordinary notes export")
    other = preview("r24-other-export", ordinary_zip.getvalue())
    assert other.status_code == 422
    detail = ErrorResponse.model_validate(other.json()).error
    assert detail.code.value == "validation_error"
    assert detail.message == "QDPX archive is missing project.qde"
    assert detail.trace_id == other.headers["X-Request-ID"]

    # Framework validation and method dispatch remain outside this leaf.
    missing = preview("r24-missing-upload", None)
    assert missing.status_code == 422
    assert ErrorResponse.model_validate(missing.json()).error.code.value == "validation_error"
    unavailable_method = client.get(path)
    assert unavailable_method.status_code == 405
    assert unavailable_method.headers["Allow"] == "POST"

    history = client.get(path.rsplit("/", 1)[0] + "/audit").json()["items"]
    assert sum(event["event_type"] == "project.import_previewed" for event in history) == 1
    retained = client.get(f"/api/research-tasks/{task['task_id']}")
    assert retained.json()["version"] == task["version"]
