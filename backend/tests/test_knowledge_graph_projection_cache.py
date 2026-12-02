"""Exercise fresh graph projection against real independent SQLite writers."""

import json
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event

import pytest
from alembic import command
from fastapi.testclient import TestClient

from qunxue_api.adapters.sqlite import knowledge_graph_projection as graph
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.knowledge_catalog import SqliteKnowledgeCatalog
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings

_PREPARE = """
import json, sys
from pathlib import Path
from alembic.script import ScriptDirectory
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.knowledge_catalog import (
    SqliteKnowledgeCatalog, knowledge_preview_content_hash,
)
path, root, migrations = map(Path, sys.argv[1:])
db = Database(f"sqlite:///{path}")
catalog = SqliteKnowledgeCatalog(db, knowledge_root=root)
release = catalog.prepare_preview(
    expected_content_hash=knowledge_preview_content_hash(root),
    expected_migration_heads=frozenset(ScriptDirectory(str(migrations)).get_heads()),
)
db.engine.dispose()
print(json.dumps({"id": release.knowledge_release_id, "digest": release.content_hash}))
"""

_MUTATE = """
import json, sqlite3, sys
db_path, pin, action = sys.argv[1:]
with sqlite3.connect(db_path) as db:
    if action == "structure":
        locator = (pin, "D1:C001")
        path, = db.execute(
            "SELECT directory_path FROM knowledge_entry_revisions "
            "WHERE knowledge_release_id=? AND knowledge_id=?", locator,
        ).fetchone()
        path = json.loads(path)
        path[-1]["title"] = "Changed path 标题"
        updated = db.execute(
            "UPDATE knowledge_entry_revisions SET title=?, directory_path=? "
            "WHERE knowledge_release_id=? AND knowledge_id=?",
            ("Changed entry 字样", json.dumps(path, ensure_ascii=False), *locator),
        )
    elif action == "body":
        updated = db.execute(
            "UPDATE knowledge_entry_revisions SET content=? "
            "WHERE knowledge_release_id=? AND knowledge_id=?",
            ("Nonstructural mutation", pin, "D1:C001"),
        )
    elif action in {"eligibility", "held-eligibility"}:
        updated = db.execute(
            "UPDATE knowledge_entry_revisions SET browse_eligible=0 "
            "WHERE knowledge_release_id=? AND knowledge_id=?", (pin, "D1:C001"),
        )
    else:
        assert action == "hide-second"
        updated = db.execute(
            "UPDATE knowledge_entry_revisions SET browse_eligible=0 "
            "WHERE knowledge_release_id=? AND knowledge_id=?", (pin, "D1:C002"),
        )
    assert updated.rowcount == 1
    if action == "held-eligibility":
        print("pending", flush=True)
        assert sys.stdin.readline().strip() == "rollback"
        db.rollback()
"""


def _record_builds(monkeypatch):
    implementation = graph.build_structural_connections
    builds = []

    def measured(inputs):
        builds.append(len(inputs))
        return implementation(inputs)

    monkeypatch.setattr(graph, "build_structural_connections", measured)
    return builds


@pytest.fixture
def graph_api(tmp_path, monkeypatch, alembic_config):
    path = tmp_path / "graph.sqlite3"
    url = f"sqlite:///{path}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "head")

    root = tmp_path / "knowledge"
    source = root / "本体论" / "graph.md"
    source.parent.mkdir(parents=True)
    database = Database(url)
    settings = Settings(_env_file=None, database_url=url, runtime_mode="mock", model_api_key=None)
    app = create_app(settings=settings, database=database, require_email_verification=False)
    app.state.knowledge_catalog = SqliteKnowledgeCatalog(database, knowledge_root=root)
    migrations = alembic_config.get_main_option("script_location")

    def prepare(title):
        source.write_text(
            f"# Graph fixture\n\n## C001 {title}\n\nBody.\n\n## C002 Unchanged Fixture\n\nBody.\n",
            encoding="utf-8",
        )
        result = subprocess.run(
            [sys.executable, "-c", _PREPARE, str(path), str(root), migrations],
            capture_output=True,
            text=True,
            timeout=20,
        )
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    try:
        with closing(TestClient(app)) as client:
            yield client, database, path, prepare
    finally:
        database.engine.dispose()


def _page(client, pin=None, **params):
    if pin is not None:
        params["knowledge_release_id"] = pin
    response = client.get("/api/knowledge/connections", params=params)
    assert response.status_code == 200, response.text
    return response


def _mutate(path, pin, action):
    result = subprocess.run(
        [sys.executable, "-c", _MUTATE, str(path), pin, action],
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert result.returncode == 0, result.stderr


def test_same_pin_and_digest_follow_separate_process_commits(graph_api, monkeypatch):
    client, _, path, prepare = graph_api
    release = prepare("First Fixture")
    pin = release["id"]
    builds = _record_builds(monkeypatch)
    original = _page(client, pin, limit=200)
    assert _page(client, pin, limit=200).content == original.content
    _mutate(path, pin, "body")
    assert _page(client, pin, limit=200).content == original.content
    assert builds == [2]

    _mutate(path, pin, "structure")
    changed = _page(client, pin, limit=200)
    assert (
        "Changed entry 字样" in changed.text
        and "Changed path 标题" in changed.text
        and changed.json()["stable_order"] == original.json()["stable_order"]
    )
    assert _page(client, pin, limit=200).content == changed.content
    # Observe the pending write from a second real connection. A rollback must not
    # be needed as an explicit cache invalidation signal.
    with subprocess.Popen(
        [sys.executable, "-c", _MUTATE, str(path), pin, "held-eligibility"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    ) as writer:
        assert writer.stdout is not None and writer.stdout.readline().strip() == "pending"
        assert _page(client, pin, limit=200).content == changed.content
        _, stderr = writer.communicate("rollback\n", timeout=20)
        assert writer.returncode == 0, stderr
    assert _page(client, pin, limit=200).content == changed.content
    _mutate(path, pin, "eligibility")
    hidden = _page(client, pin, limit=200)
    assert "Changed entry 字样" not in hidden.text
    assert hidden.json()["total_count"] < changed.json()["total_count"]
    assert builds == [2, 2, 1]
    current = client.get("/api/knowledge/releases/current").json()
    assert (current["knowledge_release_id"], current["content_hash"]) == (pin, release["digest"])


def test_current_history_and_reactivation_keep_pinned_bytes(graph_api, monkeypatch):
    client, _, _, prepare = graph_api
    a = prepare("Original Preview")
    builds = _record_builds(monkeypatch)
    a_page = _page(client, a["id"], limit=1)
    a_next = _page(client, a["id"], limit=1, cursor=a_page.json()["next_cursor"])
    assert _page(client, limit=1).content == a_page.content

    b = prepare("New Preview")
    assert a != b
    b_page = _page(client, b["id"], limit=1)
    assert _page(client, limit=1).content == b_page.content
    assert _page(client, a["id"], limit=1).content == a_page.content
    assert prepare("Original Preview") == a
    assert _page(client, limit=1).content == a_page.content
    assert _page(client, a["id"], limit=1, cursor=a_page.json()["next_cursor"]).content == (
        a_next.content
    )
    assert _page(client, b["id"], limit=1).content == b_page.content
    assert builds == [2, 2]


def test_reopened_database_replacement_cannot_reuse_old_rows(graph_api, monkeypatch):
    client, database, path, prepare = graph_api
    release = prepare("First Fixture")
    pin = release["id"]
    builds = _record_builds(monkeypatch)
    original = _page(client, pin, limit=200)
    assert _page(client, pin, limit=200).content == original.content
    replacement = path.with_name("replacement.sqlite3")
    with (
        closing(sqlite3.connect(path)) as source,
        closing(sqlite3.connect(replacement)) as backup,
    ):
        source.backup(backup)
    _mutate(replacement, pin, "hide-second")
    # Preserve the app/catalog (and its cache) across the normal close+reopen.
    # This is not a test or promise about renaming a live SQLite/WAL database.
    database.engine.dispose()
    replacement.replace(path)
    recovered = _page(client, pin, limit=200)
    assert "Unchanged Fixture" not in recovered.text
    assert recovered.json()["total_count"] < original.json()["total_count"]
    assert _page(client, pin, limit=200).content == recovered.content
    assert builds == [2, 1]
    current = client.get("/api/knowledge/releases/current").json()
    assert (current["knowledge_release_id"], current["content_hash"]) == (pin, release["digest"])


def test_older_in_flight_read_cannot_win_over_fresh_inputs(graph_api, monkeypatch):
    client, _, path, prepare = graph_api
    pin = prepare("First Fixture")["id"]
    cold_old = Event()
    finish_old = Event()
    implementation = graph.build_structural_connections

    def delay_old_input(inputs):
        if any(entry.knowledge_id == "D1:C001" for entry in inputs):
            cold_old.set()
            assert finish_old.wait(timeout=15)
        return implementation(inputs)

    monkeypatch.setattr(graph, "build_structural_connections", delay_old_input)
    with ThreadPoolExecutor(max_workers=1) as pool:
        old = pool.submit(_page, client, pin, limit=200)
        try:
            assert cold_old.wait(timeout=10)
            _mutate(path, pin, "eligibility")
            fresh = _page(client, pin, limit=200)
            assert "First Fixture" not in {
                edge["target_title"]
                for edge in fresh.json()["connections"]
                if edge["target_node_type"] == "entry"
            }
        finally:
            finish_old.set()
        assert old.result(timeout=10).json()["total_count"] > fresh.json()["total_count"]
    assert _page(client, pin, limit=200).content == fresh.content


def test_resident_projection_is_lru_bounded_by_count_and_weight(monkeypatch):
    builds = _record_builds(monkeypatch)
    inputs = (("C001", "Small", '[{"node_id":"D1","node_type":"dimension","title":"Root"}]'),)
    cache = graph.KnowledgeGraphProjection(max_releases=2)
    a = cache._project("a", inputs)
    b = cache._project("b", inputs)
    assert cache._project("a", inputs) is a
    cache._project("c", inputs)
    assert tuple(cache._projections) == ("a", "c")
    assert cache._project("b", inputs) == b and builds == [1, 1, 1, 1]

    weight = graph._projection_weight("a", inputs, a)
    cache = graph.KnowledgeGraphProjection(max_releases=2, max_retained_bytes=weight)
    cache._project("a", inputs)
    cache._project("b", inputs)
    assert tuple(cache._projections) == ("b",) and cache._weight == weight
    huge = (("C001", "Large" * 10_000, inputs[0][2]),)
    huge_result = cache._project("a", huge)
    assert len(huge_result) == 1 and cache._project("a", huge) == huge_result
    assert tuple(cache._projections) == ("b",) and cache._weight == weight
