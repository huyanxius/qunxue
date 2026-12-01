from datetime import UTC, datetime
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import inspect, text

from qunxue_api.adapters.sqlite.database import Database


def test_upgrade_preserves_existing_links_and_downgrade_requires_safe_state(
    tmp_path, monkeypatch, alembic_config,
):
    url = f"sqlite:///{tmp_path / 'availability.db'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "20261002_0463")
    database = Database(url)
    user, kb, doc = (str(uuid4()) for _ in range(3))
    # Existing link needs its referenced user, collection and document rows.
    from qunxue_api.adapters.sqlite.identity_model import UserRow
    from qunxue_api.adapters.sqlite.shared_knowledge import (
        SharedDocumentRow,
        SharedKnowledgeBaseRow,
    )

    now = datetime.now(UTC)
    with database.session() as session:
        session.add(UserRow(user_id=user, email="migration@example.test", password_hash="synthetic",
                            role="member", status="active", version=1,
                            created_at=now, updated_at=now))
        session.flush()
        session.add(SharedKnowledgeBaseRow(
            id=kb, owner_user_id=user, request_key="migration", name="资料", description="",
            share_token="migration-token", sharing_enabled=False, created_at=now, updated_at=now,
        ))
        session.add(SharedDocumentRow(
            id=doc, owner_user_id=user, request_key="migration", filename="notes.txt",
            media_type="text/plain", content_hash="hash", content=b"original", size_bytes=8,
            parse_id=str(uuid4()), status="ready", segments=[], warnings=[], created_at=now,
        ))
        session.flush()
        session.execute(text(
            "INSERT INTO shared_knowledge_documents (knowledge_base_id, document_id) VALUES (:k,:d)"
        ), {"k": kb, "d": doc})
    command.upgrade(alembic_config, "head")
    with database.engine.begin() as connection:
        assert connection.scalar(text("SELECT enabled FROM shared_knowledge_documents")) == 1
        assert connection.scalar(text("SELECT content FROM shared_documents")) == b"original"
        connection.execute(text("UPDATE shared_knowledge_documents SET enabled=0"))
    with pytest.raises(RuntimeError, match="explicit recovery"):
        command.downgrade(alembic_config, "20261002_0463")
    with database.engine.begin() as connection:
        connection.execute(text("UPDATE shared_knowledge_documents SET enabled=1"))
        connection.execute(text(
            "INSERT INTO shared_document_availability_events "
            "(event_id, knowledge_base_id, document_id, actor_user_id, enabled, created_at) "
            "VALUES (:e,:k,:d,:u,1,:t)"
        ), {"e": str(uuid4()), "k": kb, "d": doc, "u": user, "t": now})
    with pytest.raises(RuntimeError, match="explicit recovery"):
        command.downgrade(alembic_config, "20261002_0463")
    with database.engine.begin() as connection:
        connection.execute(text("DELETE FROM shared_document_availability_events"))
    command.downgrade(alembic_config, "20261002_0463")
    assert "enabled" not in {c["name"] for c in inspect(database.engine).get_columns(
        "shared_knowledge_documents"
    )}
    command.upgrade(alembic_config, "head")
    database.engine.dispose()
