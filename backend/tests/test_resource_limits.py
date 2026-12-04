import asyncio

import pytest

from qunxue_api.api.resource_limits import ResourceLimitsMiddleware


def test_actual_chunked_size_and_replay():
    async def run():
        seen = []

        async def app(scope, receive, send):
            seen.append(await receive())

        gate = ResourceLimitsMiddleware(app, json_bytes=5)
        for data, status in [(b"hello", None), (b"toolarge", 413)]:
            messages = iter([{"type": "http.request", "body": data[:2], "more_body": True},
                             {"type": "http.request", "body": data[2:]}])
            output = []

            async def receive(messages=messages):
                return next(messages)

            async def send(message, output=output):
                output.append(message)

            await gate({"type": "http", "path": "/api/test", "method": "POST", "headers": []},
                       receive, send)
            if status:
                assert output[0]["status"] == status
            else:
                assert seen[-1]["body"] == data
        assert len(seen) == 1 and gate.active == 0

    asyncio.run(run())


@pytest.mark.parametrize("failure", ["timeout", "disconnect", "crash", "capacity"])
def test_deadline_capacity_and_slots_release(failure):
    async def run():
        output, calls = [], []

        async def app(scope, receive, send):
            calls.append(1)
            raise ValueError("synthetic")

        async def receive():
            if failure == "timeout":
                await asyncio.sleep(1)
            return {"type": "http.disconnect"} if failure == "disconnect" else {
                "type": "http.request", "body": b"{}",
            }

        async def send(message):
            output.append(message)

        gate = ResourceLimitsMiddleware(app, body_seconds=0.01, max_active=1)
        scope = {"type": "http", "path": "/api/test", "method": "POST", "headers": []}
        if failure == "capacity":
            gate.active = 1
        if failure == "crash":
            with pytest.raises(ValueError):
                await gate(scope, receive, send)
        else:
            await gate(scope, receive, send)
        assert gate.active == (1 if failure == "capacity" else 0)
        if failure in {"timeout", "capacity"}:
            assert output[0]["status"] == (408 if failure == "timeout" else 429)
        assert len(calls) == int(failure == "crash")

    asyncio.run(run())


def test_upload_slot_remains_held_during_response_and_releases_on_cancellation():
    async def run():
        entered, hold = asyncio.Event(), asyncio.Event()
        output = []

        async def app(scope, receive, send):
            await receive()
            entered.set()
            await hold.wait()

        async def receive():
            return {"type": "http.request", "body": b"synthetic-upload"}

        async def send(message):
            output.append(message)

        gate = ResourceLimitsMiddleware(app, max_active=2, max_uploads=1)
        scope = {"type": "http", "path": "/api/upload", "method": "POST",
                 "headers": [(b"content-type", b"multipart/form-data; boundary=test")]}
        first = asyncio.create_task(gate(dict(scope), receive, send))
        await entered.wait()
        assert (gate.active, gate.uploads) == (1, 1)
        await gate(dict(scope), receive, send)
        assert output[0]["status"] == 429
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert (gate.active, gate.uploads) == (0, 0)
        hold.set()
        await gate(dict(scope), receive, send)
        assert (gate.active, gate.uploads) == (0, 0)

    asyncio.run(run())


def test_get_budget_does_not_consume_body_and_releases_after_response():
    async def run():
        seen = []
        output = []

        async def app(scope, receive, send):
            seen.append(scope["path"])

        async def receive():
            raise AssertionError("GET must not be spooled")

        async def send(message):
            output.append(message)

        gate = ResourceLimitsMiddleware(app, max_active=1)
        scope = {"type": "http", "path": "/api/knowledge", "method": "GET", "headers": []}
        await gate(scope, receive, send)
        assert seen == ["/api/knowledge"] and gate.active == 0
        gate.active = 1
        await gate(scope, receive, send)
        assert output[0]["status"] == 429
        await gate({**scope, "path": "/api/health"}, receive, send)
        assert seen[-1] == "/api/health"

    asyncio.run(run())
