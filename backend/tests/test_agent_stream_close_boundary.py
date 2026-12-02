"""Exercise Agent response cancellation without sockets or a model provider."""

import asyncio
import json
import threading
from contextlib import nullcontext
from types import SimpleNamespace
from uuid import UUID

import pytest
from fastapi import Response
from starlette.requests import ClientDisconnect

from qunxue_api.api.contracts.agent import AgentTurnRequest
from qunxue_api.api.routes.agent import stop_agent_run, stream_agent_turn
from qunxue_api.application.disciplinary_agent import DisciplinaryAgentApplication
from qunxue_api.modules.agent_conversation import (
    AgentInterrupted,
    AgentRunResult,
    ConversationNotFound,
    ConversationService,
)
from qunxue_api.settings import Settings

ASGI_2_3 = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}}
ASGI_2_4 = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}}
PRIVATE_FIXTURE_FAILURE = "synthetic provider diagnostic not for the SSE response"


class FixtureRunner:
    def __init__(self, *, raises: bool = False, ignores_stop: bool = False) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()
        self.observed_stop = threading.Event()
        self.worker: threading.Thread | None = None
        self.raises = raises
        self.ignores_stop = ignores_stop

    def run_stream(self, *, on_delta, is_cancelled, **_kwargs):
        self.worker = threading.current_thread()
        self.entered.set()
        for _ in range(500):
            if not self.ignores_stop and is_cancelled():
                self.observed_stop.set()
                raise AgentInterrupted("offline fixture observed cancel")
            if self.release.wait(0.01):
                break
        else:
            raise AssertionError("fixture runner watchdog expired")
        if not self.ignores_stop and is_cancelled():
            self.observed_stop.set()
            raise AgentInterrupted("offline fixture observed cancel")
        if self.raises:
            raise RuntimeError(PRIVATE_FIXTURE_FAILURE)
        on_delta("合成正文")
        return AgentRunResult(
            answer="合成正文",
            citations=(),
            release_id="fixture-release",
            provider="fixture",
            model="fixture",
        )


class RunProbe:
    def __init__(self, *, raises: bool = False, ignores_stop: bool = False) -> None:
        self.runner = FixtureRunner(raises=raises, ignores_stop=ignores_stop)
        self.user_id = UUID(int=1701)
        self.current = SimpleNamespace(user=SimpleNamespace(user_id=self.user_id))
        self.app = DisciplinaryAgentApplication(
            conversations=ConversationService.in_memory(),
            runner=self.runner,
            tools_factory=lambda: SimpleNamespace(
                release=SimpleNamespace(knowledge_release_id="fixture-release"),
                evidence={},
                web_search_enabled=False,
            ),
        )
        self.request = SimpleNamespace(
            app=SimpleNamespace(
                state=SimpleNamespace(
                    settings=Settings(_env_file=None, runtime_mode="mock", model_api_key=None),
                    disciplinary_agent_scope=lambda: nullcontext(self.app),
                )
            )
        )
        self.response = stream_agent_turn(
            payload=AgentTurnRequest(message="测试合成概念", web_search=False),
            request=self.request,
            current=self.current,
            idempotency_key="r13-offline-test",
        )
        self.peer_disconnected = asyncio.Event()
        self.frames: list[tuple[str, dict]] = []
        self.terminal_statuses: list[str] = []

    def find_run(self):
        return self.app.find_run(user_id=self.user_id, idempotency_key="r13-offline-test")

    async def observe_worker(self):
        assert await asyncio.to_thread(self.runner.entered.wait, 2), "worker never reached the fake"
        assert self.find_run().status == "running"

    async def receive(self):
        await self.peer_disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(self, message):
        body = message.get("body", b"").decode()
        if not body.startswith("event: "):
            return None
        event, _, data = body.partition("\ndata: ")
        name = event.removeprefix("event: ")
        self.frames.append((name, json.loads(data)))
        if name in {"turn_completed", "turn_interrupted", "turn_failed"}:
            self.terminal_statuses.append(self.find_run().status)
        return name

    async def require_stop_and_join(self):
        assert await asyncio.to_thread(self.runner.observed_stop.wait, 1), (
            "transport closed without sending the cooperative worker stop signal"
        )
        await self.join_worker()
        self.require_interrupted()

    async def join_worker(self):
        worker = self.runner.worker
        assert worker is not None
        await asyncio.to_thread(worker.join, 2)
        assert not worker.is_alive()

    def require_interrupted(self):
        final = self.find_run()
        assert final.status == "interrupted"
        assert (
            self.app.get_conversation(
                user_id=self.user_id, conversation_id=final.conversation_id
            ).turns
            == ()
        )

    async def cleanup(self, stream=None):
        self.runner.release.set()
        self.peer_disconnected.set()
        if stream is not None:
            if not stream.done():
                stream.cancel()
            await asyncio.gather(stream, return_exceptions=True)
        await self.response.body_iterator.aclose()
        if worker := self.runner.worker:
            await asyncio.to_thread(worker.join, 2)
            assert not worker.is_alive()


@pytest.mark.parametrize("held_frame", ["agent_status", "turn_started"])
def test_transport_disconnect_during_a_held_send_stops_own_run_without_gc(held_frame):
    async def scenario():
        p = RunProbe()
        pending_frame = asyncio.Event()

        async def send(message):
            label = await p.send(message)
            if label == held_frame:
                pending_frame.set()
                await asyncio.Future()

        stream = asyncio.create_task(p.response(ASGI_2_3, p.receive, send))
        try:
            await asyncio.wait_for(pending_frame.wait(), timeout=2)
            await p.observe_worker()
            p.peer_disconnected.set()
            await asyncio.wait_for(stream, timeout=2)
            # Keep the response alive and its iterator unclosed until after this
            # assertion. GC/async-generator aclose cannot be the source of stop.
            await p.require_stop_and_join()
            assert not p.terminal_statuses
        finally:
            await p.cleanup(stream)

    asyncio.run(scenario())


def test_late_runner_return_is_interrupted_before_a_turn_can_be_saved():
    async def scenario():
        p = RunProbe(ignores_stop=True)
        pending_frame = asyncio.Event()

        async def send(message):
            if await p.send(message) == "agent_status":
                pending_frame.set()
                await asyncio.Future()

        stream = asyncio.create_task(p.response(ASGI_2_3, p.receive, send))
        try:
            await asyncio.wait_for(pending_frame.wait(), timeout=2)
            await p.observe_worker()
            p.peer_disconnected.set()
            await asyncio.wait_for(stream, timeout=2)
            # This synthetic runner deliberately ignores cancellation; it
            # returns success only now. The application, not the fake, must
            # fence durable completion. The already-started work was not killed.
            assert p.find_run().status == "running"
            assert not p.runner.observed_stop.is_set()
            p.runner.release.set()
            await p.join_worker()
            p.require_interrupted()
            assert not p.terminal_statuses
        finally:
            await p.cleanup(stream)

    asyncio.run(scenario())


def test_generator_close_at_first_frame_stops_worker():
    async def scenario():
        p = RunProbe()
        try:
            assert "thinking" in await anext(p.response.body_iterator)
            await p.observe_worker()
            await p.response.body_iterator.aclose()
            await p.require_stop_and_join()
        finally:
            await p.cleanup()

    asyncio.run(scenario())


def test_send_exception_is_not_swallowed_and_stops_worker():
    async def scenario():
        p = RunProbe()

        async def send(message):
            if await p.send(message) == "agent_status":
                await p.observe_worker()
                raise OSError("local ASGI transport closed")

        try:
            with pytest.raises(ClientDisconnect):
                await asyncio.wait_for(p.response(ASGI_2_4, p.receive, send), timeout=2)
            await p.require_stop_and_join()
            assert not p.terminal_statuses
        finally:
            await p.cleanup()

    asyncio.run(scenario())


@pytest.mark.parametrize("resolves", ["complete", "explicit-stop", "runner-error"])
def test_normal_and_exceptional_exits_preserve_ordered_wire_and_persistence(resolves):
    async def scenario():
        p = RunProbe(raises=resolves == "runner-error")
        run_started = asyncio.Event()

        async def send(message):
            if await p.send(message) == "turn_started":
                run_started.set()

        assert p.response.headers["content-type"] == "text/event-stream; charset=utf-8"
        assert p.response.headers["cache-control"] == "no-cache"
        assert p.response.headers["x-accel-buffering"] == "no"
        stream = asyncio.create_task(p.response(ASGI_2_3, p.receive, send))
        try:
            await asyncio.wait_for(run_started.wait(), timeout=2)
            await p.observe_worker()
            if resolves == "explicit-stop":
                run_id = p.find_run().run_id
                stranger = SimpleNamespace(user=SimpleNamespace(user_id=UUID(int=1702)))
                with pytest.raises(ConversationNotFound):
                    stop_agent_run(run_id, p.request, Response(), stranger, "wrong-owner-fixture")
                assert not p.find_run().cancel_requested
                stop_http = Response()
                receipt = stop_agent_run(
                    run_id, p.request, stop_http, p.current, "correct-owner-fixture"
                )
                assert stop_http.status_code == 202 and receipt.cancel_requested
            else:
                p.runner.release.set()
            await asyncio.wait_for(stream, timeout=2)
            expected = {
                "complete": ("completed", "turn_completed"),
                "explicit-stop": ("interrupted", "turn_interrupted"),
                "runner-error": ("failed", "turn_failed"),
            }[resolves]
            status, terminal = expected
            assert [name for name, _ in p.frames] == [
                "agent_status",
                "turn_started",
                *(["agent_status", "assistant_delta"] if resolves == "complete" else []),
                terminal,
            ]
            assert p.terminal_statuses == [
                status
            ]  # Durable state was written before the final SSE.
            run = p.find_run()
            assert run.status == status
            assert p.runner.observed_stop.is_set() == (resolves == "explicit-stop")
            saved = p.app.get_conversation(user_id=p.user_id, conversation_id=run.conversation_id)
            assert len(saved.turns) == int(resolves == "complete")
            if resolves == "runner-error":
                assert p.frames[-1][1]["code"] == "agent_unavailable"
                assert PRIVATE_FIXTURE_FAILURE not in json.dumps(p.frames)
        finally:
            await p.cleanup(stream)

    asyncio.run(scenario())
