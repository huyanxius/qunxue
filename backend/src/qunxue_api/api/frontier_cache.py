"""Bounded, revision-qualified response cache for public frontier projections only."""

import asyncio
from collections import OrderedDict, defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from hashlib import sha256

from fastapi import FastAPI, Request, Response
from fastapi.routing import APIRoute

from qunxue_api.modules.frontier_knowledge import frontier_today

_PUBLIC_PATHS = {
    "/api/frontier/summaries",
    "/api/frontier/search",
    "/api/frontier/topics",
    "/api/frontier/trends",
    "/api/frontier/sources",
    "/api/frontier/overview",
    "/api/frontier/calendar",
    "/api/frontier/period-report",
}
_MAX_ENTRIES = 64
_MAX_BYTES = 32 * 1024 * 1024

type _Handler = Callable[[Request], Awaitable[Response]]
type _CacheKey = tuple[int, str, str, tuple[tuple[str, str], ...]]
type _Page = tuple[bytes | memoryview, str]


def _revision_reader(app: FastAPI) -> Callable[[], int] | None:
    store = getattr(app.state, "frontier_store", None)
    read = getattr(store, "read_revision", None)
    return read if callable(read) else None


def _page(response: Response) -> _Page:
    body = response.body
    return body, '"' + sha256(body).hexdigest() + '"'


def _validated_response(request: Request, page: _Page) -> Response:
    body, etag = page
    # Browser conditional reuse, not broader CDN caching or stale withdrawals.
    headers = {"ETag": etag, "Cache-Control": "public, max-age=0, must-revalidate"}
    matches = [
        tag.strip().removeprefix("W/")
        for tag in request.headers.get("if-none-match", "").split(",")
    ]
    if etag in matches or "*" in matches:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


class _FrontierPublicCache:
    def __init__(self, read_revision: Callable[[], int]) -> None:
        self._read_revision = read_revision
        self._pages: OrderedDict[_CacheKey, _Page] = OrderedDict()
        self._path_locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    async def read(self, request: Request, handler: _Handler) -> Response:
        revision = await asyncio.to_thread(self._read_revision)
        path = request.url.path
        key = (
            revision,
            frontier_today().isoformat(),
            path,
            tuple(sorted(request.query_params.multi_items())),
        )
        async with self._path_locks[path]:
            page = self._pages.get(key)
            if page is None:
                response = await handler(request)
                if response.status_code != 200:
                    return response
                page = _page(response)
                # Never publish a payload under a revision that changed mid-read.
                after = await asyncio.to_thread(self._read_revision)
                if after == revision and len(page[0]) <= _MAX_BYTES:
                    self._pages[key] = page
                    while (
                        len(self._pages) > _MAX_ENTRIES
                        or sum(len(entry[0]) for entry in self._pages.values()) > _MAX_BYTES
                    ):
                        self._pages.popitem(last=False)
            else:
                self._pages.move_to_end(key)
        return _validated_response(request, page)


@asynccontextmanager
async def frontier_public_cache_lifespan(
    app: FastAPI,
) -> AsyncIterator[dict[str, _FrontierPublicCache]]:
    # ASGI copies this state into the requests of this lifespan, not into the
    # retained app object. Locks belong to the serving loop that creates them.
    read_revision = _revision_reader(app)
    yield {"frontier_public_cache": _FrontierPublicCache(read_revision)} if read_revision else {}


class FrontierPublicReadRoute(APIRoute):
    def get_route_handler(self) -> _Handler:
        handler = super().get_route_handler()

        async def cached(request: Request) -> Response:
            if request.url.path not in _PUBLIC_PATHS:
                return await handler(request)
            cache: _FrontierPublicCache | None = getattr(
                request.state, "frontier_public_cache", None
            )
            if cache is not None:
                return await cache.read(request, handler)
            # Clients or standalone mounts without lifespan still receive the
            # existing HTTP validators for live projections, but retain no cache.
            response = await handler(request)
            if response.status_code != 200 or _revision_reader(request.app) is None:
                return response
            return _validated_response(request, _page(response))

        return cached
