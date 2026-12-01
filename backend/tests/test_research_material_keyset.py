"""Exercise the actual material-list route against a migrated synthetic SQLite database."""

import base64
import json
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from time import perf_counter
from uuid import UUID

from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import event, insert, update
from test_private_response_cache import assert_private
from test_research_material_api import _authenticate, _task, _upload

from qunxue_api.adapters.sqlite.research_material_model import ResearchMaterialRow

_CURSOR = "X-Qunxue-Materials-Cursor"
_KEYSET = {"pagination": "keyset-v1"}
_EPOCH = datetime(2026, 11, 29, 7, 0, 0, 123456, tzinfo=UTC)


def _path(task: str) -> str:
    return f"/api/research-tasks/{task}/materials"


def _id(number: int) -> str:
    return str(UUID(int=number))


def _seed(client: TestClient, owner: str, task: str, numbers: Iterable[int]) -> None:
    with client.app.state.database.session(immediate=True) as session:
        session.execute(
            insert(ResearchMaterialRow),
            [
                {
                    "material_id": _id(i),
                    "user_id": owner,
                    "task_id": task,
                    "idempotency_key": f"synthetic-r36-{i}",
                    "original_filename": f"m{i:04}.txt",
                    "display_name": f"m{i:04}.txt",
                    "media_type": "text/plain",
                    "material_format": "txt",
                    "material_kind": "other",
                    "size_bytes": 1,
                    "content_hash": "a" * 64,
                    "status": "uploaded",
                    "processing_policy_version": "1",
                    "created_at": _EPOCH,
                    "updated_at": _EPOCH,
                }
                for i in numbers
            ],
        )


def _edit(client: TestClient, number: int, **changes: object) -> None:
    with client.app.state.database.session(immediate=True) as session:
        session.execute(
            update(ResearchMaterialRow)
            .where(ResearchMaterialRow.material_id == _id(number))
            .values(**changes)
        )


def _material_ids(response: Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["material_id"] for item in response.json()["items"]]


def _switch_identity(client: TestClient) -> str:
    client.cookies.clear()
    return str(_authenticate(client)["user"]["user_id"])


def test_legacy_windows_and_body_remain_identical(unstarted_client: TestClient) -> None:
    client = unstarted_client
    owner, task = _switch_identity(client), _task(client)
    empty = client.get(_path(task), params=_KEYSET)
    assert _material_ids(empty) == []
    assert empty.headers[_CURSOR] == "end"
    _seed(client, owner, task, range(1, 101))
    legacy = client.get(_path(task))
    end_at_100 = client.get(_path(task), params=_KEYSET)
    assert end_at_100.headers[_CURSOR] == "end"
    assert end_at_100.content == legacy.content
    _seed(client, owner, task, [101])
    legacy = client.get(_path(task))
    junk = client.get(
        _path(task),
        params=[
            ("limit", "wrong"),
            ("limit", "duplicate"),
            ("offset", "100"),
            ("cursor", "not-a-cursor"),
            ("pagination", "ignored-future-mode"),
        ],
    )
    opted = client.get(_path(task), params=_KEYSET)
    assert _material_ids(legacy) == [_id(i) for i in range(101, 1, -1)]
    assert legacy.content == junk.content == opted.content
    assert _CURSOR not in legacy.headers and _CURSOR not in junk.headers
    for response in (legacy, junk, opted):
        assert_private(response)
    token = opted.headers[_CURSOR]
    assert token.startswith("v1.") and owner not in token
    last = client.get(_path(task), params={**_KEYSET, "cursor": token})
    assert _material_ids(last) == [_id(1)]
    assert last.headers[_CURSOR] == "end"


def test_keyset_traverses_nonidentical_microseconds_and_ties(unstarted_client: TestClient) -> None:
    client = unstarted_client
    owner, task = _switch_identity(client), _task(client)
    _seed(client, owner, task, range(1, 105))
    _edit(client, 2, created_at=_EPOCH + timedelta(microseconds=1))
    _edit(client, 104, created_at=_EPOCH - timedelta(microseconds=1))
    first = client.get(_path(task), params={**_KEYSET, "limit": "11"})
    all_ids = _material_ids(first)
    token = first.headers[_CURSOR]
    for _ in range(9):
        assert token != "end"
        page = client.get(_path(task), params={**_KEYSET, "cursor": token})
        all_ids.extend(_material_ids(page))
        token = page.headers[_CURSOR]
    assert token == "end"
    assert all_ids == [_id(2), *(_id(i) for i in range(103, 2, -1)), _id(1), _id(104)]


def test_cursor_survives_changes_between_http_requests(unstarted_client: TestClient) -> None:
    client = unstarted_client
    owner, task = _switch_identity(client), _task(client)
    _seed(client, owner, task, range(2, 15, 2))
    first = client.get(_path(task), params={**_KEYSET, "limit": "3"})
    assert _material_ids(first) == [_id(14), _id(12), _id(10)]
    token = first.headers[_CURSOR]
    _seed(client, owner, task, [1, 13, 17])
    _edit(client, 17, created_at=_EPOCH + timedelta(microseconds=1))
    # Moving updated_at does not move a row across the keyset boundary.
    _edit(client, 8, updated_at=_EPOCH + timedelta(hours=2))
    _edit(client, 10, status="deleted", deleted_at=_EPOCH)
    _edit(client, 6, status="deleted", deleted_at=_EPOCH)
    second = client.get(_path(task), params={**_KEYSET, "limit": "3", "cursor": token})
    assert _material_ids(second) == [_id(8), _id(4), _id(2)]
    third = client.get(_path(task), params={**_KEYSET, "cursor": second.headers[_CURSOR]})
    assert _material_ids(third) == [_id(1)]
    assert third.headers[_CURSOR] == "end"
    refreshed = client.get(_path(task), params={**_KEYSET, "limit": "3"})
    assert _material_ids(refreshed) == [_id(17), _id(14), _id(13)]


def _forge_shape(token: str, index: int, value: object) -> str:
    """Build malformed/noncanonical synthetic cursor inputs for contract tests."""
    encoded = token.removeprefix("v1.")
    domain = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    domain[index] = value
    compact = json.dumps(domain, separators=(",", ":")).encode()
    return "v1." + base64.urlsafe_b64encode(compact).rstrip(b"=").decode()


def test_cursor_validation_is_scoped_and_auth_runs_first(unstarted_client: TestClient) -> None:
    client = unstarted_client
    owner, task, second_task = _switch_identity(client), _task(client), _task(client)
    _seed(client, owner, task, [1, 2])
    first = client.get(_path(task), params={**_KEYSET, "limit": "1"})
    token = first.headers[_CURSOR]
    for params in (
        {**_KEYSET, "limit": "0"},
        {**_KEYSET, "limit": "101"},
        {**_KEYSET, "limit": "01"},
        {**_KEYSET, "limit": "٢"},
        {**_KEYSET, "limit": "2", "cursor": token},
        {**_KEYSET, "offset": "0"},
        {**_KEYSET, "cursor": token[0:16]},
        {**_KEYSET, "cursor": token + "="},
        {**_KEYSET, "cursor": token.replace("v1.", "v2.", 1)},
        {**_KEYSET, "cursor": "v1." + "A" * 385},
        {**_KEYSET, "cursor": _forge_shape(token, 1, "2026-02-30T01:02:03.123456Z")},
        {**_KEYSET, "cursor": _forge_shape(token, 1, "2026-11-29T07:00:00.123456+00:00")},
        {**_KEYSET, "cursor": _forge_shape(token, 2, "FFFFFFFF-0000-0000-0000-000000000001")},
        {**_KEYSET, "cursor": _forge_shape(token, 3, True)},
        [*list(_KEYSET.items()), ("pagination", "other")],
        [*list(_KEYSET.items()), ("limit", "1"), ("limit", "1")],
        [*list(_KEYSET.items()), ("cursor", token), ("cursor", token)],
    ):
        invalid = client.get(_path(task), params=params)
        assert invalid.status_code == 422, invalid.text
        assert invalid.json()["error"]["code"] == "validation_error"
        assert token not in invalid.text and _CURSOR not in invalid.headers
    assert client.get(_path(second_task), params={**_KEYSET, "cursor": token}).status_code == 422

    client.cookies.clear()
    assert client.get(_path(task), params={**_KEYSET, "cursor": "invalid"}).status_code == 401
    _switch_identity(client)
    own = _task(client)
    assert client.get(_path(task), params={**_KEYSET, "cursor": token}).status_code == 404
    assert client.get(_path(task), params={**_KEYSET, "cursor": "invalid"}).status_code == 404
    assert client.get(_path(own), params={**_KEYSET, "cursor": token}).status_code == 422


def test_probe_row_does_not_validate_an_unreturned_parse(unstarted_client: TestClient) -> None:
    client = unstarted_client
    owner, task = _switch_identity(client), _task(client)
    _seed(client, owner, task, [1, 2])
    _edit(client, 1, current_parse_id=_id(1001), current_parse_version=1, status="ready")
    first = client.get(_path(task), params={**_KEYSET, "limit": "1"})
    assert _material_ids(first) == [_id(2)]
    assert first.headers[_CURSOR].startswith("v1.")
    # Visible corruption retains the existing server error on both modes.
    http = TestClient(client.app, cookies=client.cookies, raise_server_exceptions=False)
    try:
        legacy = http.get(_path(task))
        second = http.get(_path(task), params={**_KEYSET, "cursor": first.headers[_CURSOR]})
        assert legacy.status_code == second.status_code == 500
        assert legacy.content == second.content
    finally:
        http.close()


def test_summary_parity_detail_access_and_cors(unstarted_client: TestClient) -> None:
    client = unstarted_client
    _switch_identity(client)
    task = _task(client)
    uploaded = _upload(client, task)
    assert uploaded.status_code == 201, uploaded.text
    material = uploaded.json()["material_id"]
    origin = "http://127.0.0.1:5173"
    listing = client.get(_path(task), params=_KEYSET, headers={"Origin": origin})
    assert _material_ids(listing) == [material]
    assert listing.content == client.get(_path(task)).content
    assert listing.headers[_CURSOR] == "end"
    assert listing.headers["access-control-allow-origin"] == origin
    assert listing.headers["access-control-allow-credentials"] == "true"
    assert _CURSOR.lower() in listing.headers["access-control-expose-headers"].lower()
    assert listing.json()["items"][0]["segment_count"] == 2
    disallowed = client.get(
        _path(task), params=_KEYSET, headers={"Origin": "https://outside.example.invalid"}
    )
    assert "access-control-allow-origin" not in disallowed.headers
    detail = client.get(f"{_path(task)}/{material}")
    assert detail.status_code == 200
    assert detail.json()["segments"][0]["text"] == "第一段访谈。"
    schema = client.get("/openapi.json").json()
    operation = schema["paths"]["/api/research-tasks/{task_id}/materials"]["get"]
    assert operation["responses"]["200"]["headers"][_CURSOR]["schema"] == {"type": "string"}


def test_large_mixed_scope_reads_have_constant_query_count(unstarted_client: TestClient) -> None:
    client = unstarted_client
    other = _switch_identity(client)
    foreign = _task(client)
    _seed(client, other, foreign, range(3_000, 3_700))
    owner = _switch_identity(client)
    task, sibling = _task(client), _task(client)
    _seed(client, owner, sibling, range(2_000, 2_777))
    _seed(client, owner, task, range(1, 1_601))
    engine = client.app.state.database.engine
    statements = []

    def capture(_conn, _cursor, statement, parameters, _context, _executemany):
        statements.append((statement, parameters))

    def read(params: dict[str, str]) -> tuple[Response, int, list[str], float]:
        statements.clear()
        event.listen(engine, "before_cursor_execute", capture)
        started = perf_counter()
        try:
            response = client.get(_path(task), params=params)
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        elapsed_ms = 1000 * (perf_counter() - started)
        sql, args = next((sql, args) for sql, args in statements if "bounded_material_keys" in sql)
        assert "research_material_parse_versions.full_text" not in sql
        assert "research_material_parse_versions.structured_document" not in sql
        assert "research_material_blocks.text" not in sql
        assert "research_material_blobs" not in sql
        with engine.connect() as connection:
            plan = [row[3] for row in connection.exec_driver_sql(f"EXPLAIN QUERY PLAN {sql}", args)]
        return response, len(statements), plan, elapsed_ms

    one, n_one, plan_one, ms_one = read({**_KEYSET, "limit": "1"})
    hundred, n_hundred, plan_hundred, ms_hundred = read({**_KEYSET, "limit": "100"})
    assert _material_ids(one) == [_id(1_600)]
    assert _material_ids(hundred) == [_id(i) for i in range(1_600, 1_500, -1)]
    token = hundred.headers[_CURSOR]
    for _ in range(14):
        page = client.get(_path(task), params={**_KEYSET, "cursor": token})
        assert page.status_code == 200
        token = page.headers[_CURSOR]
    deep, n_deep, plan_deep, ms_deep = read({**_KEYSET, "cursor": token})
    assert _material_ids(deep) == [_id(i) for i in range(100, 0, -1)]
    assert deep.headers[_CURSOR] == "end"
    assert n_one == n_hundred == n_deep <= 6
    assert len(plan_one) and len(plan_hundred) and len(plan_deep)
    print(
        f"R36 scoped=1600 other=1477: n=1,100,deep100 SELECTs={n_one},{n_hundred},{n_deep}; "
        f"local samples only in ms={ms_one:.2f},{ms_hundred:.2f},{ms_deep:.2f}"
    )
    print("R36 first-page query plan:", " | ".join(plan_hundred))
    print("R36 deep-page query plan:", " | ".join(plan_deep))
