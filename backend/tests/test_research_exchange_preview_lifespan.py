"""An ordinary QDPX preview must own its single slot inside the serving lifespan."""

import asyncio
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from qunxue_api.api.routes import research_exchange as exchange_routes
from qunxue_api.application import research_project_exchange
from qunxue_api.modules.research_exchange import QdpxProject, export_qdpx


def _small_export(name: str) -> bytes:
    project = QdpxProject(project_id=None, name=name, origin="local-classroom-fixture")
    data = export_qdpx(project).payload
    assert 0 < len(data) < 4096
    return data


def _task_id(client: httpx.Client) -> tuple[str, int]:
    registered = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": str(uuid4())},
        json={"email": "qdpx-restart@example.invalid", "password": "local-synthetic-passphrase"},
    )
    assert registered.status_code == 201
    created = client.post(
        "/api/research-tasks",
        headers={"Idempotency-Key": str(uuid4())},
        json={"entry_mode": "existing_research", "project_title": "两轮合成 QDPX 预览"},
    )
    assert created.status_code == 201
    task = created.json()
    return str(task["task_id"]), int(task["version"])


def _run_preview_pair(
    client: httpx.Client,
    monkeypatch: pytest.MonkeyPatch,
    task_id: str,
    number: int,
) -> tuple[list[int], list[str]]:
    names = [f"预览{number}甲", f"预览{number}乙"]
    payloads = [_small_export(name) for name in names]
    arrivals: list[str] = []
    release = threading.Event()
    started_first = threading.Event()
    second_at_slot = threading.Event()
    keys = [str(uuid4()), str(uuid4())]
    path = f"/api/research-tasks/{task_id}/exchange/qdpx-preview"
    original_import = research_project_exchange.import_qdpx
    original_request_id: Callable[[Request], str] = exchange_routes.request_id_for

    def controlled_import(payload: bytes):
        arrivals.append(names[payloads.index(payload)])
        if payload == payloads[0]:
            started_first.set()
            assert release.wait(8), "held valid first parser was not released"
        return original_import(payload)

    def mark_route_arrival(request: Request) -> str:
        if request.url.path == path and request.headers.get("Idempotency-Key") == keys[1]:
            # Run on the next loop turn so the second route has reached
            # its first suspension (or its lock has already failed).
            asyncio.get_running_loop().call_soon(second_at_slot.set)
        return original_request_id(request)

    def open_preview(index: int):
        return client.post(
            path,
            headers={"Idempotency-Key": keys[index]},
            files={"file": ("local-project.qdpx", payloads[index], "application/vnd.qdpx")},
        )

    with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=2) as workers:
        patch.setattr(research_project_exchange, "import_qdpx", controlled_import)
        patch.setattr(exchange_routes, "request_id_for", mark_route_arrival)
        first = workers.submit(open_preview, 0)
        try:
            assert started_first.wait(6), "authorized first preview did not reach the real parser"
            second = workers.submit(open_preview, 1)
            assert second_at_slot.wait(6), "authorized second preview did not reach the route"
            assert arrivals == names[:1], "more than one parser entered before slot release"
        finally:
            release.set()
        replies = [first.result(timeout=8), second.result(timeout=8)]
    statuses = [reply.status_code for reply in replies]
    for index, reply in enumerate(replies):
        if reply.status_code == 200:
            assert reply.json()["project"]["name"] == names[index]
            assert reply.json()["valid"] is True
            assert reply.json()["restored"] is False
            assert reply.json()["validation_scope"] == "official-xsd"
    return statuses, arrivals


def test_two_lifespans_of_one_app_keep_ordinary_concurrent_previews(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Each TestClient context starts the real app lifespan and a new portal loop.
    # The underlying app and its synthetic task/account remain the same.
    client = TestClient(unstarted_client.app, raise_server_exceptions=False)
    with client:
        task_id, version = _task_id(client)
        first, parsed_first = _run_preview_pair(client, monkeypatch, task_id, 1)
    with client:
        second, parsed_second = _run_preview_pair(client, monkeypatch, task_id, 2)
        retained = client.get(f"/api/research-tasks/{task_id}")
        audit = client.get(f"/api/research-tasks/{task_id}/exchange/audit")
    assert [first, second] == [[200, 200], [200, 200]], (first, second, parsed_first, parsed_second)
    assert parsed_first == ["预览1甲", "预览1乙"]
    assert parsed_second == ["预览2甲", "预览2乙"]
    assert retained.json()["version"] == version
    assert sum(e["event_type"] == "project.import_previewed" for e in audit.json()["items"]) == 4


@pytest.mark.parametrize("after_disconnect", ["queued-preview", "shutdown"])
def test_disconnected_preview_keeps_the_slot_until_its_worker_finishes(
    unstarted_client: TestClient, monkeypatch: pytest.MonkeyPatch, after_disconnect: str,
) -> None:
    client = unstarted_client
    with client:
        task_id, version = _task_id(client)
    cookies = dict(client.cookies)
    app = client.app
    assert isinstance(app, FastAPI)
    path = f"/api/research-tasks/{task_id}/exchange/qdpx-preview"
    one = _small_export("断开后继续的原预览")
    two = _small_export("等待旧解析结束的新预览")
    keys = [str(uuid4()), str(uuid4())]
    original_import = research_project_exchange.import_qdpx
    original_request_id: Callable[[Request], str] = exchange_routes.request_id_for
    worker_names: list[str] = []
    release = threading.Event()

    async def exercise() -> None:
        loop = asyncio.get_running_loop()
        first_entered = asyncio.Event()
        second_at_slot = asyncio.Event()
        caller_left = asyncio.Event()

        def controlled_import(payload: bytes):
            if payload == one:
                worker_names.append("first")
                loop.call_soon_threadsafe(first_entered.set)
                assert release.wait(8), "the first preview parser was not released"
            else:
                worker_names.append("second")
            return original_import(payload)

        def mark_route_arrival(request: Request) -> str:
            if request.url.path == path and request.headers.get("Idempotency-Key") == keys[1]:
                loop.call_soon(second_at_slot.set)
            return original_request_id(request)

        async def session():
            async with app.router.lifespan_context(app) as state:
                async def serve(scope, receive, send):
                    await app({**scope, "state": dict(state or {})}, receive, send)

                transport = httpx.ASGITransport(app=serve)
                async with httpx.AsyncClient(
                    transport=transport, base_url="http://testserver", cookies=cookies,
                ) as http:
                    first = asyncio.create_task(http.post(
                        path, headers={"Idempotency-Key": keys[0]},
                        files={"file": ("local-project.qdpx", one, "application/vnd.qdpx")},
                    ))
                    try:
                        await asyncio.wait_for(first_entered.wait(), timeout=6)
                        first.cancel()
                        with pytest.raises(asyncio.CancelledError):
                            await first
                        caller_left.set()
                        assert worker_names == ["first"]
                        if after_disconnect == "queued-preview":
                            queued = asyncio.create_task(http.post(
                                path, headers={"Idempotency-Key": keys[1]},
                                files={"file": ("local-project.qdpx", two, "application/vnd.qdpx")},
                            ))
                            try:
                                await asyncio.wait_for(second_at_slot.wait(), timeout=6)
                                assert worker_names == ["first"]
                                assert not queued.done()
                            finally:
                                release.set()
                                result = await asyncio.wait_for(queued, timeout=8)
                            assert result.status_code == 200
                            assert result.json()["project"]["name"] == "等待旧解析结束的新预览"
                    finally:
                        if not first.done():
                            first.cancel()
                            await asyncio.gather(first, return_exceptions=True)

        with monkeypatch.context() as patch:
            patch.setattr(research_project_exchange, "import_qdpx", controlled_import)
            patch.setattr(exchange_routes, "request_id_for", mark_route_arrival)
            lifecycle = asyncio.create_task(session())
            try:
                await asyncio.wait_for(caller_left.wait(), timeout=6)
                if after_disconnect == "shutdown":
                    done, _ = await asyncio.wait({lifecycle}, timeout=0.05)
                    assert not done, "lifespan retired while its shielded preview was running"
                    release.set()
                await asyncio.wait_for(asyncio.shield(lifecycle), timeout=8)
            finally:
                release.set()
                if not lifecycle.done():
                    await asyncio.wait_for(lifecycle, timeout=8)

    asyncio.run(exercise())
    expected = ["first", "second"] if after_disconnect == "queued-preview" else ["first"]
    assert worker_names == expected
    with client:
        retained = client.get(f"/api/research-tasks/{task_id}")
        audit = client.get(f"/api/research-tasks/{task_id}/exchange/audit")
    assert retained.json()["version"] == version
    events = audit.json()["items"]
    assert sum(e["event_type"] == "project.import_previewed" for e in events) == len(expected)
