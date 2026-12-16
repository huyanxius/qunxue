"""Lifespan-owned workers for the SQLite research material queue."""

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from concurrent.futures import Executor
from contextlib import AbstractContextManager, asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError

from qunxue_api.modules.research_materials import MaterialIngestionJob, MaterialParseError

_WORKER_COUNT = 2
_TASK_NAME = "qunxue-material-ingestion"


class _Ingestion(Protocol):
    def process_ingestion(self, job_id: UUID) -> MaterialIngestionJob | None: ...

    def recoverable_ingestion_ids(self, *, limit: int) -> tuple[UUID, ...]: ...


class _ExecutorFactory(Protocol):
    def __call__(self, *, max_workers: int, thread_name_prefix: str) -> Executor: ...


@dataclass(frozen=True, slots=True, kw_only=True)
class MaterialIngestionDispatch:
    """A reusable factory; no session, executor or event loop survives a lifespan."""

    scope: Callable[[], AbstractContextManager[_Ingestion]]
    executor_factory: _ExecutorFactory
    logger: logging.Logger

    def _process(self, job_id: UUID) -> None:
        try:
            with self.scope() as application:
                application.process_ingestion(job_id)
        except MaterialParseError:
            self.logger.info(
                "research material ingestion needs user action",
                extra={"job_id": str(job_id)},
            )
        except Exception:
            self.logger.exception(
                "research material ingestion attempt failed",
                extra={"job_id": str(job_id)},
            )

    def _recoverable(self) -> tuple[UUID, ...]:
        with self.scope() as application:
            return application.recoverable_ingestion_ids(limit=_WORKER_COUNT)

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[Callable[[UUID], None]]:
        loop = asyncio.get_running_loop()
        executor = self.executor_factory(
            max_workers=_WORKER_COUNT,
            thread_name_prefix=_TASK_NAME,
        )
        in_flight: set[UUID] = set()

        def schedule(job_id: UUID) -> None:
            # SQLite holds work that cannot start in this lifespan yet.
            if job_id in in_flight or len(in_flight) >= _WORKER_COUNT:
                return
            future = executor.submit(self._process, job_id)
            in_flight.add(job_id)
            future.add_done_callback(
                lambda _future: loop.call_soon_threadsafe(in_flight.discard, job_id)
            )

        async def recover() -> None:
            if len(in_flight) >= _WORKER_COUNT:
                return
            scan = asyncio.create_task(asyncio.to_thread(self._recoverable))
            try:
                job_ids = await asyncio.shield(scan)
            except asyncio.CancelledError:
                # Cancelling to_thread does not stop the SQL query. Close its
                # session before returning and leave its jobs for the next start.
                with suppress(Exception):
                    await scan
                raise
            for job_id in job_ids:
                schedule(job_id)

        async def poll() -> None:
            while True:
                await asyncio.sleep(1)
                try:
                    await recover()
                except SQLAlchemyError:
                    self.logger.exception("research material ingestion scan failed")

        try:
            await recover()
            poll_task = asyncio.create_task(poll(), name=_TASK_NAME)
            try:
                yield schedule
            finally:
                poll_task.cancel()
                with suppress(asyncio.CancelledError):
                    await poll_task
        finally:
            await asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=False)
