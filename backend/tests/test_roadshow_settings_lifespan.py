"""Exercise the Roadshow HTTP file owner through real app lifespans."""

import errno
import json
import os
import subprocess
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from threading import Barrier
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic_settings import SettingsConfigDict

from qunxue_api.api.roadshow_settings_files import RoadshowSettingsFiles
from qunxue_api.api.routes import roadshow
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings

if sys.platform == "linux":
    import fcntl


class _LocalSettings(Settings):
    # No local/deployment dotenv is read, without relying on the dynamically typed
    # BaseSettings _env_file constructor override in this strict-typed test.
    model_config = SettingsConfigDict(env_file=None)


@dataclass
class _Case:
    a_app: FastAPI
    b_app: FastAPI
    a: TestClient
    b: TestClient
    path: Path
    payload: dict[str, object]
    stores: list[RoadshowSettingsFiles]

    @property
    def original(self) -> Path:
        return self.path.with_name("roadshow.original.json")


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


@pytest.fixture
def local_case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, alembic_config: Config,
) -> Iterator[_Case]:
    url = f"sqlite:///{tmp_path / 'service.sqlite'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "head")

    def confirmed_app() -> FastAPI:
        return create_app(
            settings=_LocalSettings(
                database_url=url, runtime_mode="mock",
                model_base_url=None, model_api_key=None, model_name=None,
                model_extra_headers={}, model_sft_resource_id=None, session_cookie_secure=False,
            ),
            require_email_verification=False,
        )

    stores: list[RoadshowSettingsFiles] = []

    class RecordingSettingsFiles(RoadshowSettingsFiles):
        def __init__(self, path: Path) -> None:
            super().__init__(path)
            stores.append(self)

    monkeypatch.setattr(roadshow, "RoadshowSettingsFiles", RecordingSettingsFiles)
    directory = tmp_path / "display"
    directory.mkdir()
    path = directory / "roadshow.json"
    # Redirect the formal routes' default file only to this private fixture.
    # No auth, session, application scope or request-state override.
    monkeypatch.setattr(roadshow, "CONFIG_PATH", path)
    a_app, b_app = confirmed_app(), confirmed_app()
    assert a_app.state.database.engine is not b_app.state.database.engine
    with (
        TestClient(a_app, raise_server_exceptions=False) as a,
        TestClient(b_app, raise_server_exceptions=False) as b,
    ):
        details = {
            "email": "roadshow-fixture@example.invalid",
            "password": "fixture-only-passphrase",
        }
        registration = a.post("/api/session/register", headers=_key(), json=details)
        login = b.post("/api/session/login", headers=_key(), json=details)
        assert (registration.status_code, login.status_code) == (201, 200)
        assert len(a.cookies) == len(b.cookies) == 1 and dict(a.cookies) != dict(b.cookies)
        assert not path.exists()  # starting either real lifespan did not access/create the file
        payload: dict[str, object] = {"cases": [
            {"title": "a synthetic case", "keywords": ["fixture"], "question": "Question?",
             "options": ["option"], "steps": ["step"], "answer": "original"},
        ]}
        path.write_text(json.dumps({"user_id": registration.json()["user"]["user_id"], **payload}))
        path.chmod(0o600)
        yield _Case(a_app, b_app, a, b, path, payload, stores)


def _serialized_answer(path: Path) -> str:
    return json.loads(path.read_text())["cases"][0]["answer"]


def _save(client: TestClient, payload: dict[str, object], answer: str):
    data = json.loads(json.dumps(payload))
    data["cases"][0]["answer"] = answer
    return client.put("/api/roadshow", headers=_key(), json=data)


def test_independent_legitimate_saves_publish_complete_files(
    local_case: _Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = local_case
    assert case.a.get("/api/roadshow").status_code == case.b.get("/api/roadshow").status_code == 200
    assert len(case.stores) == 2 and case.stores[0] is not case.stores[1]
    assert all(store.path == case.path for store in case.stores)
    assert [_save(case.a, case.payload, "one").status_code,
            _save(case.b, case.payload, "two").status_code] == [200, 200]

    barrier = Barrier(2, timeout=8)
    actual = Path.replace
    staging_paths: list[Path] = []

    def rendezvous(temporary: Path, destination: Path):
        if destination == case.path:
            staging_paths.append(temporary)
            barrier.wait()
        return actual(temporary, destination)

    with monkeypatch.context() as hold, ThreadPoolExecutor(max_workers=2) as pool:
        hold.setattr(Path, "replace", rendezvous)
        a = pool.submit(_save, case.a, case.payload, "concurrent A")
        b = pool.submit(_save, case.b, case.payload, "concurrent B")
        assert [response.status_code for response in (a.result(), b.result())] == [200, 200]
    assert len(set(staging_paths)) == 2
    assert all(path.parent == case.path.parent for path in staging_paths)
    assert not any(path.exists() for path in staging_paths)
    persisted = case.a.get("/api/roadshow")
    assert persisted.status_code == 200
    assert persisted.json()["cases"][0]["answer"] in {"concurrent A", "concurrent B"}
    assert _serialized_answer(case.path) == persisted.json()["cases"][0]["answer"]
    if os.name == "posix":
        assert case.path.stat().st_mode & 0o777 == 0o600


def test_two_first_lookups_preserve_one_original_and_reset_restores_it(
    local_case: _Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = local_case
    staged: list[Path] = []
    locked_inodes: list[tuple[int, int]] = []
    barrier = Barrier(2, timeout=8)

    assert not case.original.exists()
    with monkeypatch.context() as hold, ThreadPoolExecutor(max_workers=2) as pool:
        if sys.platform == "linux":
            actual_flock = fcntl.flock
            actual_replace = Path.replace

            def rendezvous(fd: int, operation: int) -> None:
                if operation == fcntl.LOCK_EX:
                    stat = os.fstat(fd)
                    locked_inodes.append((stat.st_dev, stat.st_ino))
                    barrier.wait()
                actual_flock(fd, operation)

            def record_replace(temporary: Path, destination: Path) -> Path:
                if destination == case.original:
                    staged.append(temporary)
                return actual_replace(temporary, destination)

            hold.setattr(fcntl, "flock", rendezvous)
            hold.setattr(Path, "replace", record_replace)
        else:
            actual_link = Path.hardlink_to

            def rendezvous_link(destination: Path, temporary: Path) -> Path:
                if destination == case.original:
                    staged.append(temporary)
                    barrier.wait()
                return actual_link(destination, temporary)

            hold.setattr(Path, "hardlink_to", rendezvous_link)
        a = pool.submit(case.a.get, "/api/roadshow")
        b = pool.submit(case.b.get, "/api/roadshow")
        assert [response.status_code for response in (a.result(), b.result())] == [200, 200]
    if sys.platform == "linux":
        directory = case.path.parent.stat()
        assert locked_inodes == [(directory.st_dev, directory.st_ino)] * 2
        assert len(staged) == 1
    else:
        assert len(set(staged)) == 2
    assert all(path.parent == case.path.parent and not path.exists() for path in staged)
    assert {path.name for path in case.path.parent.iterdir()} == {
        case.path.name, case.original.name,
    }

    preserved = case.original.read_bytes()
    identity = (case.original.stat().st_ino, case.original.stat().st_mtime_ns)
    assert _serialized_answer(case.original) == "original"
    assert _save(case.a, case.payload, "before reset").status_code == 200
    reset = case.b.post("/api/roadshow/reset", headers=_key())
    assert reset.status_code == 200 and reset.json()["cases"][0]["answer"] == "original"
    assert _serialized_answer(case.path) == "original"
    assert case.original.read_bytes() == preserved
    assert (case.original.stat().st_ino, case.original.stat().st_mtime_ns) == identity
    if os.name == "posix":
        assert case.original.stat().st_mode & 0o777 == 0o600


@pytest.mark.skipif(sys.platform != "linux", reason="Exercises the Linux publication path")
def test_first_read_and_save_on_replace_capable_storage_without_hardlinks(
    local_case: _Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = local_case
    before = case.path.read_bytes()

    def reject_links(destination: Path, staging: Path) -> Path:
        raise OSError(errno.EOPNOTSUPP, "This fixture does not provide hard links", destination)

    with monkeypatch.context() as fixture:
        fixture.setattr(Path, "hardlink_to", reject_links)
        first = case.a.get("/api/roadshow")
        assert first.status_code == 200
        assert first.json()["cases"][0]["answer"] == "original"
        assert case.path.read_bytes() == before
        assert json.loads(case.original.read_bytes()) == json.loads(before)
        assert _save(case.b, case.payload, "saved without links").status_code == 200
    assert _serialized_answer(case.path) == "saved without links"
    assert _serialized_answer(case.original) == "original"
    assert {path.name for path in case.path.parent.iterdir()} == {
        case.path.name, case.original.name,
    }


def _assert_linux_directory_is_unlocked(directory: Path) -> None:
    assert sys.platform == "linux"
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    finally:
        os.close(fd)


@pytest.mark.skipif(sys.platform != "linux", reason="Exercises process exit under Linux flock")
def test_process_exit_before_snapshot_replace_does_not_block_http_retry(
    local_case: _Case,
) -> None:
    case = local_case
    before = case.path.read_bytes()
    crashed = subprocess.run(
        [sys.executable, "-B", "-c", """
import os
import sys
from pathlib import Path
from unittest.mock import patch
from qunxue_api.api.roadshow_settings_files import RoadshowSettingsFiles

def stop_before_replace(staging, target):
    assert staging.is_file() and not target.exists()
    os._exit(73)

store = RoadshowSettingsFiles(Path(sys.argv[1]))
with patch.object(Path, "replace", stop_before_replace):
    store.preserve_original({"never_publish": True})
""", str(case.path)],
        check=False, timeout=15,
    )
    assert crashed.returncode == 73
    assert not case.original.exists() and case.path.read_bytes() == before
    # A killed process cannot unlink its private stage. Never publish or sweep it
    # while recovering a subsequent request.
    (stale,) = case.path.parent.glob(f".{case.original.name}-*.tmp")
    assert json.loads(stale.read_bytes()) == {"never_publish": True}
    _assert_linux_directory_is_unlocked(case.path.parent)
    assert case.a.get("/api/roadshow").status_code == 200
    assert json.loads(case.original.read_bytes()) == json.loads(before)
    assert json.loads(stale.read_bytes()) == {"never_publish": True}


def test_filesystem_replace_failure_removes_only_its_private_staging_file(
    local_case: _Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = local_case
    assert case.a.get("/api/roadshow").status_code == 200
    failure_destination = case.path.with_name("test-directory-obstruction")
    failure_destination.mkdir()
    before = case.path.read_bytes(), case.original.read_bytes()
    paths = {p.name for p in case.path.parent.iterdir()}
    actual = Path.replace
    fail: list[OSError] = []

    def real_failure(temporary: Path, destination: Path):
        if destination == case.path:
            try:
                # Real file-onto-directory replacement is refused by the filesystem.
                return actual(temporary, failure_destination)
            except OSError as error:
                fail.append(error)
                raise
        return actual(temporary, destination)

    with monkeypatch.context() as faults:
        faults.setattr(Path, "replace", real_failure)
        assert _save(case.a, case.payload, "failed").status_code == 500
    assert len(fail) == 1
    assert (case.path.read_bytes(), case.original.read_bytes()) == before
    assert {p.name for p in case.path.parent.iterdir()} == paths
    read_after = case.b.get("/api/roadshow")
    assert read_after.status_code == 200 and read_after.json()["cases"][0]["answer"] == "original"
    assert _save(case.b, case.payload, "successful retry").status_code == 200


@pytest.mark.skipif(sys.platform != "linux", reason="Exercises Linux directory locking")
def test_first_snapshot_replace_failure_releases_lock_and_cleans_its_stage(
    local_case: _Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = local_case
    before = case.path.read_bytes()
    unowned_stage = case.path.with_name(f".{case.original.name}-unowned.tmp")
    unowned_stage.write_text("separate stage")
    blocked = case.path.with_name("replace-obstruction")
    blocked.mkdir()
    actual = Path.replace

    def obstruct(stage: Path, destination: Path) -> Path:
        return actual(stage, blocked if destination == case.original else destination)

    with monkeypatch.context() as faults:
        faults.setattr(Path, "replace", obstruct)
        assert case.a.get("/api/roadshow").status_code == 500
    assert not case.original.exists()
    assert case.path.read_bytes() == before
    assert list(case.path.parent.glob("*.tmp")) == [unowned_stage]
    assert unowned_stage.read_text() == "separate stage"
    _assert_linux_directory_is_unlocked(case.path.parent)
    assert case.b.get("/api/roadshow").status_code == 200
    assert json.loads(case.original.read_bytes()) == json.loads(before)
    assert unowned_stage.read_text() == "separate stage"


def test_owner_and_missing_behavior_survive_reusable_lifespans(
    local_case: _Case,
) -> None:
    case = local_case
    raw = case.path.read_bytes()
    with TestClient(case.a_app) as reopened:
        assert len(case.stores) == 3 and len({id(item) for item in case.stores}) == 3
        assert reopened.get("/api/roadshow").status_code == 401
    response = case.b.post(
        "/api/session/register", headers=_key(),
        json={"email": "unrelated-fixture@example.invalid", "password": "fixture-only-passphrase"},
    )
    assert response.status_code == 201
    assert case.b.get("/api/roadshow").status_code == 404
    assert case.b.put("/api/roadshow", headers=_key(), json=case.payload).status_code == 404
    assert case.b.post("/api/roadshow/reset", headers=_key()).status_code == 404
    assert case.path.read_bytes() == raw and not case.original.exists()
    assert {path.name for path in case.path.parent.iterdir()} == {case.path.name}
    case.path.unlink()
    assert case.a.get("/api/roadshow").status_code == 404
