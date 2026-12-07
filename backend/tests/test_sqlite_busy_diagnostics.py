import logging
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from time import monotonic

import pytest
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError, OperationalError

from qunxue_api.adapters.sqlite import database as database_adapter
from qunxue_api.adapters.sqlite.database import Database

_INSERT = "INSERT INTO private_rows (value) VALUES (?)"
_VALUE = "synthetic-sensitive-parameter"


@pytest.fixture
def handles(tmp_path: Path) -> Iterator[tuple[Database, Database]]:
    url = f"sqlite:///{tmp_path / 'synthetic-private-database.sqlite3'}"
    writer, contender = Database(url), Database(url)
    try:
        with writer.engine.begin() as connection:
            connection.exec_driver_sql("CREATE TABLE private_rows (value TEXT PRIMARY KEY)")
            assert connection.exec_driver_sql("PRAGMA journal_mode").scalar_one() == "wal"
        with contender.engine.begin() as connection:
            assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar_one() == 5000
            connection.exec_driver_sql("PRAGMA busy_timeout=20")
        yield writer, contender
    finally:
        writer.engine.dispose()
        contender.engine.dispose()


@pytest.fixture
def busy_log(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> pytest.LogCaptureFixture:
    # In-process Alembic tests use fileConfig and disable this existing logger.
    # The API normally starts in a separate process; isolate that state here.
    monkeypatch.setattr(database_adapter.logger, "disabled", False)
    caplog.set_level(logging.WARNING, logger=database_adapter.__name__)
    return caplog


def _busy_warnings(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [record for record in caplog.records if record.name == database_adapter.__name__]


def _try_insert(database: Database, value: str = _VALUE) -> None:
    with database.session() as session:
        session.connection().exec_driver_sql(_INSERT, (value,))


def test_write_contention_is_reported_without_replacing_or_retrying_sqlite_error(handles, busy_log):
    writer, contender = handles
    attempted = []

    @event.listens_for(contender.engine, "before_cursor_execute")
    def count_writes(_connection, _cursor, statement, *_rest):
        if statement == _INSERT:
            attempted.append(statement)

    with writer.session(immediate=True) as session:
        session.connection().exec_driver_sql(_INSERT, ("writer",))
        started = monotonic()
        with pytest.raises(OperationalError) as caught:
            _try_insert(contender)
        assert monotonic() - started >= 0.01
        assert len(attempted) == 1
        assert caught.value.orig.sqlite_errorcode == sqlite3.SQLITE_BUSY
        assert caught.value.statement == _INSERT
        assert caught.value.params == (_VALUE,)
        assert not caught.value.connection_invalidated

    assert contender.is_ready()
    _try_insert(contender)
    assert len(attempted) == 2
    with contender.session() as session:
        assert session.connection().exec_driver_sql(
            "SELECT value FROM private_rows ORDER BY value"
        ).scalars().all() == [_VALUE, "writer"]

    (record,) = _busy_warnings(busy_log)
    assert record.levelno == logging.WARNING
    assert record.exc_info is None and record.stack_info is None
    assert logging.Formatter().format(record) == 'sqlite_busy {"suppressed_since_last_report":0}'
    assert _VALUE not in busy_log.text
    assert "private_rows" not in busy_log.text
    assert "synthetic-private-database.sqlite3" not in busy_log.text


def test_wal_snapshot_upgrade_has_the_same_busy_signal(handles, busy_log):
    writer, reader = handles
    with pytest.raises(OperationalError) as caught, reader.session() as session:
        connection = session.connection()
        connection.exec_driver_sql("BEGIN")
        assert connection.exec_driver_sql("SELECT count(*) FROM private_rows").scalar_one() == 0
        _try_insert(writer, "newer-snapshot")
        connection.exec_driver_sql(_INSERT, (_VALUE,))

    assert caught.value.orig.sqlite_errorcode == sqlite3.SQLITE_BUSY_SNAPSHOT
    assert [r.getMessage() for r in _busy_warnings(busy_log)] == [
        'sqlite_busy {"suppressed_since_last_report":0}'
    ]
    _try_insert(reader)


def test_locked_and_constraint_failures_do_not_count_as_busy(handles, busy_log):
    database, _ = handles
    _try_insert(database)
    with pytest.raises(IntegrityError) as duplicate:
        _try_insert(database)
    assert duplicate.value.orig.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY

    with database.session() as session:
        connection = session.connection()
        connection.exec_driver_sql(_INSERT, ("other",))
        with connection.exec_driver_sql("SELECT value FROM private_rows") as rows:
            assert rows.fetchone() is not None
            with pytest.raises(OperationalError) as locked:
                connection.exec_driver_sql("DROP TABLE private_rows")
            assert locked.value.orig.sqlite_errorcode == sqlite3.SQLITE_LOCKED
    assert _busy_warnings(busy_log) == []


def test_busy_burst_is_bounded_per_engine_and_reports_again_after_cooldown(
    handles, busy_log, monkeypatch
):
    writer, contender = handles
    other_contender = Database(str(contender.engine.url))
    current_time = [100.0]
    monkeypatch.setattr(database_adapter, "monotonic", lambda: current_time[0])
    try:
        with other_contender.engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA busy_timeout=1")
        with writer.session(immediate=True):
            for instant in (100.0, 100.0, 129.999, 130.0):
                current_time[0] = instant
                with pytest.raises(OperationalError) as caught:
                    _try_insert(contender)
                assert caught.value.orig.sqlite_errorcode == sqlite3.SQLITE_BUSY
            # This second engine has its own reporting window.
            with pytest.raises(OperationalError):
                _try_insert(other_contender)
    finally:
        other_contender.engine.dispose()

    assert [r.getMessage() for r in _busy_warnings(busy_log)] == [
        'sqlite_busy {"suppressed_since_last_report":0}',
        'sqlite_busy {"suppressed_since_last_report":2}',
        'sqlite_busy {"suppressed_since_last_report":0}',
    ]


def test_failing_warning_handler_cannot_hide_the_original_database_error(
    handles, busy_log, monkeypatch
):
    writer, contender = handles
    warning_attempts = 0

    def fail_warning(*_args, **_kwargs):
        nonlocal warning_attempts
        warning_attempts += 1
        raise RuntimeError("synthetic bad logging handler")

    monkeypatch.setattr(database_adapter.logger, "warning", fail_warning)
    with writer.session(immediate=True), pytest.raises(OperationalError) as caught:
        _try_insert(contender)
    assert caught.value.orig.sqlite_errorcode == sqlite3.SQLITE_BUSY
    _try_insert(contender)
    assert warning_attempts == 1
