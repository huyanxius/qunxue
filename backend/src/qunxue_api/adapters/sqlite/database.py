import logging
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Any

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine, ExceptionContext
from sqlalchemy.orm import Session, sessionmaker

logger = logging.getLogger(__name__)
_SQLITE_BUSY_REPORT_INTERVAL_SECONDS = 30.0


class Database:
    def __init__(self, database_url: str) -> None:
        self._ensure_sqlite_parent(database_url)
        connect_args: dict[str, Any] = {}
        if database_url.startswith("sqlite"):
            connect_args = {"check_same_thread": False, "timeout": 5}

        self.engine = create_engine(
            database_url,
            connect_args=connect_args,
            pool_pre_ping=True,
        )
        if self.engine.dialect.name == "sqlite":
            self._configure_sqlite(self.engine)
        self._session_factory = sessionmaker(bind=self.engine, expire_on_commit=False)

    @staticmethod
    def _ensure_sqlite_parent(database_url: str) -> None:
        prefix = "sqlite:///"
        if not database_url.startswith(prefix):
            return
        database_path = database_url.removeprefix(prefix)
        if database_path == ":memory:":
            return
        Path(database_path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _configure_sqlite(engine: Engine) -> None:
        @event.listens_for(engine, "connect")
        def set_sqlite_pragmas(dbapi_connection: Any, _connection_record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.close()

        report_lock = Lock()
        next_report_at = float("-inf")
        suppressed = 0

        @event.listens_for(engine, "handle_error")
        def record_sqlite_busy(context: ExceptionContext) -> None:
            error = context.original_exception
            if not isinstance(error, sqlite3.OperationalError):
                return
            code = getattr(error, "sqlite_errorcode", None)
            # Extended SQLite results keep the primary result in the low byte.
            if not isinstance(code, int) or code & 0xFF != sqlite3.SQLITE_BUSY:
                return
            if not logger.isEnabledFor(logging.WARNING):
                return

            nonlocal next_report_at, suppressed
            with report_lock:
                now = monotonic()
                if now < next_report_at:
                    suppressed += 1
                    return
                next_report_at = now + _SQLITE_BUSY_REPORT_INTERVAL_SECONDS
                since_last_report, suppressed = suppressed, 0

            # Never stringify the exception: it may be wrapped with SQL and parameters.
            # A broken logging sink must not replace the original database error.
            with suppress(Exception):
                logger.warning('sqlite_busy {"suppressed_since_last_report":%d}', since_last_report)

    @contextmanager
    def session(self, *, immediate: bool = False) -> Iterator[Session]:
        session = self._session_factory()
        try:
            if immediate:
                session.connection().exec_driver_sql("BEGIN IMMEDIATE")
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def is_ready(self) -> bool:
        with self.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return True
