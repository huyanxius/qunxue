"""Serve the real public Frontier route through restarted and separate app lifespans."""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import httpx
import pytest
from alembic import command
from fastapi import FastAPI

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.frontier_repository import SqliteFrontierStore
from qunxue_api.api import frontier_cache
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings

_URL = "/api/frontier/summaries"
_PARAMS = {"as_of": "2026-12-01", "limit": 1}
_CACHE_CONTROL = "public, max-age=0, must-revalidate"
_WAIT = 10


@pytest.fixture
def make_frontier_app(tmp_path, monkeypatch, alembic_config):
    databases = []
    seed = json.loads(
        (Path(__file__).parents[1] / "data/frontier-seed.json").read_text(encoding="utf-8")
    )

    def create(label):
        url = f"sqlite:///{tmp_path}/{label}.db"
        with monkeypatch.context() as environment:
            environment.setenv("QUNXUE_DATABASE_URL", url)
            command.upgrade(alembic_config, "head")
        database = Database(url)
        databases.append(database)
        settings = Settings(
            _env_file=None,
            database_url=url,
            runtime_mode="mock",
            model_base_url=None,
            model_api_key=None,
            model_name=None,
            model_extra_headers={},
            model_sft_resource_id=None,
        )
        app = create_app(settings=settings, database=database)
        fixture = deepcopy(seed)
        for row in fixture["records"]:
            row["title"] = f"{label} 夹具：{row['title']}"
        app.state.frontier_store.import_seed(fixture)
        return app

    yield create
    for database in databases:
        database.engine.dispose()


@asynccontextmanager
async def _frontier_http(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    # HTTPX's transport handles real ASGI HTTP; the server normally copies the
    # lifespan state into each request scope. Execute that same state handoff.
    async with app.router.lifespan_context(app) as state:
        async def serve(scope, receive, send):
            await app({**scope, "state": dict(state or {})}, receive, send)

        transport = httpx.ASGITransport(app=serve, raise_app_exceptions=False)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://frontier.test",
        ) as client:
            yield client


class _LockProbe:
    """Observe contention without replacing the underlying asyncio lock semantics."""

    def __init__(self, monkeypatch):
        self.waiting = None
        self.errors = []
        probe = self

        class ObservedLock(asyncio.Lock):
            async def acquire(self):
                if self.locked() and probe.waiting is not None:
                    probe.waiting.set()
                try:
                    return await super().acquire()
                except RuntimeError as error:
                    probe.errors.append(str(error))
                    raise

        # Only this cache module is instrumented; real app libraries retain normal asyncio.
        monkeypatch.setattr(
            frontier_cache,
            "asyncio",
            SimpleNamespace(Lock=ObservedLock, to_thread=asyncio.to_thread),
        )


async def _overlap(
    app, client, probe, monkeypatch, *, offset, cancel_waiter=False, same_key=False,
):
    loop = asyncio.get_running_loop()
    entered = asyncio.Event()
    release = Event()
    probe.waiting = asyncio.Event()
    original_search = app.state.frontier_service.search
    calls = []

    def hold_first_projection(**params):
        calls.append(params["offset"])
        if params["offset"] == offset:
            loop.call_soon_threadsafe(entered.set)
            if not release.wait(_WAIT):
                raise AssertionError("the synthetic first request was not released")
        return original_search(**params)

    with monkeypatch.context() as patches:
        patches.setattr(app.state.frontier_service, "search", hold_first_projection)
        active = []
        try:
            first = asyncio.create_task(client.get(_URL, params={**_PARAMS, "offset": offset}))
            active.append(first)
            await asyncio.wait_for(entered.wait(), _WAIT)
            second_offset = offset if same_key else offset + 1
            second = asyncio.create_task(
                client.get(_URL, params={**_PARAMS, "offset": second_offset})
            )
            active.append(second)
            await asyncio.wait_for(probe.waiting.wait(), _WAIT)
            if cancel_waiter:
                second.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await second
            release.set()
            leader = await asyncio.wait_for(first, _WAIT)
            if cancel_waiter:
                followup = await client.get(
                    _URL,
                    params={**_PARAMS, "offset": offset},
                    headers={"If-None-Match": leader.headers["etag"]},
                )
                assert followup.status_code == 304 and not followup.content
                return [leader], calls
            return [leader, await asyncio.wait_for(second, _WAIT)], calls
        finally:
            release.set()
            await asyncio.gather(*active, return_exceptions=True)
            probe.waiting = None


def _assert_public_page(response):
    assert response.status_code == 200
    assert response.json()["items"]
    assert response.headers["cache-control"] == _CACHE_CONTROL
    assert response.headers["etag"] == f'"{sha256(response.content).hexdigest()}"'


def test_two_lifespans_on_one_app_serve_contending_cold_queries(make_frontier_app, monkeypatch):
    app = make_frontier_app("same-instance")
    probe = _LockProbe(monkeypatch)

    async def serve_round(offset):
        async with _frontier_http(app) as client:
            return await _overlap(app, client, probe, monkeypatch, offset=offset)

    first, first_calls = asyncio.run(serve_round(0))
    second, second_calls = asyncio.run(serve_round(2))
    statuses = [[response.status_code for response in phase] for phase in (first, second)]
    assert statuses == [[200, 200], [200, 200]], (statuses, probe.errors)
    for response in (*first, *second):
        _assert_public_page(response)
    assert first_calls == [0, 1]
    assert second_calls == [2, 3]
    assert not probe.errors


def test_cancelled_cache_waiter_does_not_add_a_projection(make_frontier_app, monkeypatch):
    app = make_frontier_app("cancel-waiter")
    probe = _LockProbe(monkeypatch)

    async def run():
        async with _frontier_http(app) as client:
            cancelled = await _overlap(
                app, client, probe, monkeypatch, offset=0, cancel_waiter=True
            )
            coalesced = await _overlap(app, client, probe, monkeypatch, offset=2, same_key=True)
            return cancelled, coalesced

    (responses, calls), (coalesced, coalesced_calls) = asyncio.run(run())
    assert [response.status_code for response in responses] == [200]
    assert calls == [0]
    assert [response.status_code for response in coalesced] == [200, 200]
    assert coalesced[0].content == coalesced[1].content
    assert coalesced_calls == [2]
    assert not probe.errors


def test_real_apps_isolate_public_cache_and_revalidate_committed_withdrawal(
    make_frontier_app, monkeypatch
):
    app_a = make_frontier_app("app-alpha")
    app_b = make_frontier_app("app-beta")
    assert app_a.state.frontier_store.read_revision() == app_b.state.frontier_store.read_revision()

    async def run():
        async with _frontier_http(app_a) as alpha, _frontier_http(app_b) as beta:
            first = await alpha.get(_URL, params=_PARAMS)
            other = await beta.get(_URL, params=_PARAMS)
            _assert_public_page(first)
            _assert_public_page(other)
            label_a, label_b = (response.json()["items"][0]["title"] for response in (first, other))
            assert label_a.startswith("app-alpha")
            assert label_b.startswith("app-beta")
            assert first.content != other.content and first.headers["etag"] != other.headers["etag"]

            def cache_miss(**_kwargs):
                raise AssertionError("warm public projection was recomputed")

            with monkeypatch.context() as warm:
                warm.setattr(app_a.state.frontier_service, "search", cache_miss)
                same = await alpha.get(_URL, params=_PARAMS)
                assert same.content == first.content
                not_modified = await alpha.get(
                    _URL, params=_PARAMS, headers={"If-None-Match": f'W/{first.headers["etag"]}'}
                )
                assert not_modified.status_code == 304 and not not_modified.content
                assert not_modified.headers["etag"] == first.headers["etag"]
                assert not_modified.headers["cache-control"] == _CACHE_CONTROL

            writer = SqliteFrontierStore(app_a.state.database)
            assert await asyncio.to_thread(writer.withdraw, first.json()["items"][0]["id"])
            changed = await alpha.get(
                _URL, params=_PARAMS, headers={"If-None-Match": first.headers["etag"]}
            )
            _assert_public_page(changed)
            assert changed.json()["total"] == first.json()["total"] - 1
            assert changed.headers["etag"] != first.headers["etag"]
            still_same = await beta.get(
                _URL, params=_PARAMS, headers={"If-None-Match": other.headers["etag"]}
            )
            assert still_same.status_code == 304

            malformed = await alpha.get(_URL, params={**_PARAMS, "limit": 0})
            missing = await alpha.get("/api/frontier/records/missing-fixture")
            assert [malformed.status_code, missing.status_code] == [422, 404]
            assert all("etag" not in result.headers for result in (malformed, missing))

    asyncio.run(run())
