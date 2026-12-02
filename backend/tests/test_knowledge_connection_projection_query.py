"""Ensure structural graph requests do not materialize the knowledge manuscripts."""

from contextlib import closing

from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import event

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.knowledge_catalog import SqliteKnowledgeCatalog
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.knowledge_catalog import KnowledgeUsePurpose
from qunxue_api.settings import Settings


def test_pinned_structural_pages_select_only_the_graph_fields(
    tmp_path, monkeypatch, alembic_config
):
    url = f"sqlite:///{tmp_path / 'projection.sqlite3'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "head")
    source = tmp_path / "catalog" / "本体论" / "graph.md"
    source.parent.mkdir(parents=True)
    source.write_text(
        "# Root\n\n## C001 First graph fixture\n\nFirst body.\n\n"
        "## C002 Second graph fixture\n\nSecond body.\n",
        encoding="utf-8",
    )
    database = Database(url)
    settings = Settings(_env_file=None, database_url=url, runtime_mode="mock", model_api_key=None)
    app = create_app(settings=settings, database=database, require_email_verification=False)
    catalog = SqliteKnowledgeCatalog(database, knowledge_root=source.parents[1])
    app.state.knowledge_catalog = catalog
    pin = catalog.current_release(purpose=KnowledgeUsePurpose.BROWSE).knowledge_release_id
    queries = []

    def trace(_conn, _cursor, statement, *_args):
        queries.append(statement)

    event.listen(database.engine, "before_cursor_execute", trace)
    try:
        with closing(TestClient(app)) as client:
            args = {"knowledge_release_id": pin, "limit": 1}
            first = client.get("/api/knowledge/connections", params=args)
            assert first.status_code == 200, first.text
            token = first.json()["next_cursor"]
            assert token
            second = client.get("/api/knowledge/connections", params={**args, "cursor": token})
            assert second.status_code == 200, second.text
        assert "body." not in first.text + second.text
        assert first.json()["knowledge_release_id"] == second.json()["knowledge_release_id"] == pin
        assert first.json()["stable_order"] != second.json()["stable_order"]
        assert len(queries) == 4 and all(q.lstrip().startswith("SELECT") for q in queries)
        entry_queries = [q for q in queries if "FROM knowledge_entry_revisions" in q]
        assert len(entry_queries) == 2
        for query in entry_queries:
            projection = query.split("FROM", 1)[0].removeprefix("SELECT").strip().split(",")
            expected = {"knowledge_id", "title", "directory_path"}
            assert {
                field.strip().removeprefix("knowledge_entry_revisions.") for field in projection
            } == (expected)
    finally:
        event.remove(database.engine, "before_cursor_execute", trace)
        database.engine.dispose()
