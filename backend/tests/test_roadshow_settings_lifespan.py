"""Exercise the Roadshow HTTP file owner through real app lifespans."""

import json
import os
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
    actual = Path.hardlink_to
    staged: list[Path] = []
    barrier = Barrier(2, timeout=8)

    def rendezvous(destination: Path, temporary: Path):
        if destination == case.original:
            staged.append(temporary)
            barrier.wait()
        return actual(destination, temporary)

    assert not case.original.exists()
    with monkeypatch.context() as hold, ThreadPoolExecutor(max_workers=2) as pool:
        hold.setattr(Path, "hardlink_to", rendezvous)
        a = pool.submit(case.a.get, "/api/roadshow")
        b = pool.submit(case.b.get, "/api/roadshow")
        assert [response.status_code for response in (a.result(), b.result())] == [200, 200]
    assert len(set(staged)) == 2
    assert all(path.parent == case.path.parent for path in staged)
    assert not any(path.exists() for path in staged)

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
    assert _save(case.b, case.payload, "successful retry").status_code == 200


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
    case.path.unlink()
    assert case.a.get("/api/roadshow").status_code == 404
