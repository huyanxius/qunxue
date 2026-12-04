from dataclasses import replace
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from test_agent_memory import register
from test_shared_knowledge_api import create_library, upload

from qunxue_api.adapters.research_agent.shared_knowledge import SharedKnowledgeReferences
from qunxue_api.modules.agent_conversation import AgentCitation, AgentTurn
from qunxue_api.modules.shared_knowledge import SharedKnowledgeUnavailable


def evidence_tools():
    target = SimpleNamespace(evidence={}, selected_evidence_ids=())

    def select(ids):
        target.selected_evidence_ids = tuple(ids)

    target.select_evidence = select
    return target


def shared_setup(client):
    owner = UUID(register(client))
    kb = create_library(client)
    removed = upload(client, kb["id"], "synthetic withdrawn research")
    kept = upload(client, kb["id"], "synthetic retained research", filename="retained.txt")
    with client.app.state.shared_knowledge_scope() as app:
        app.update(owner, UUID(kb["id"]), sharing_enabled=True)
    client.cookies.clear()
    reader = UUID(register(client))
    with client.app.state.shared_knowledge_scope() as app:
        app.join(reader, kb["share_token"])
    return owner, reader, UUID(kb["id"]), removed, kept


def revoke(client, kind, owner, reader, kb_id, document_id):
    # A different request/transaction commits while the first retrieval is in progress.
    with client.app.state.shared_knowledge_scope() as app:
        if kind == "close-sharing":
            app.update(owner, kb_id, sharing_enabled=False)
        elif kind == "unsubscribe":
            app.leave(reader, kb_id)
        elif kind == "delete-library":
            app.delete(owner, kb_id)
        elif kind == "detach":
            app.detach(owner, kb_id, document_id)
        else:
            assert kind == "disable"
            app.set_document_enabled(owner, kb_id, document_id, False)


@pytest.mark.parametrize(
    "kind",
    [
        "close-sharing",
        "unsubscribe",
        "delete-library",
        "detach",
    ],
)
def test_revocation_during_retrieval_blocks_old_snapshot(plain_client, kind):
    client = plain_client
    owner, reader, kb_id, withdrawn, kept = shared_setup(client)
    calls = []
    target = evidence_tools()

    class Retriever:
        def search_chunks(self, *, chunks, **kwargs):
            calls.append(chunks)
            assert {c.text for c in chunks} == {
                "synthetic withdrawn research",
                "synthetic retained research",
            }
            revoke(client, kind, owner, reader, kb_id, UUID(withdrawn["id"]))
            return SimpleNamespace(
                hits=[SimpleNamespace(chunk=chunk) for chunk in chunks],
                mode="synthetic",
                degraded_reason=None,
            )

    with client.app.state.shared_knowledge_scope() as app:
        references = SharedKnowledgeReferences(app, Retriever())
        if kind in {"close-sharing", "unsubscribe", "delete-library"}:
            with pytest.raises(SharedKnowledgeUnavailable):
                references.prepare(user_id=reader, kb_id=kb_id, query="research", tools=target)
            assert target.evidence == {} and target.selected_evidence_ids == ()
            assert not hasattr(target, "shared_reference_context")
        else:
            result = references.prepare(
                user_id=reader,
                kb_id=kb_id,
                query="research",
                tools=target,
            )
            assert len(result) == 1
            assert result[0]["excerpt"] == "synthetic retained research"
            assert all(e.material_id == kept["id"] for e in target.evidence.values())
            assert set(target.selected_evidence_ids) == set(target.evidence)
            assert "withdrawn" not in str(target.shared_reference_context)
    assert len(calls) == 1


@pytest.mark.parametrize("kind", ["close-sharing", "unsubscribe", "delete-library"])
def test_revocation_before_retrieval_never_calls_retriever(plain_client, kind):
    client = plain_client
    owner, reader, kb_id, withdrawn, _ = shared_setup(client)
    revoke(client, kind, owner, reader, kb_id, UUID(withdrawn["id"]))

    class Retriever:
        def search_chunks(self, **kwargs):
            pytest.fail("Revoked collection must be rejected before retrieval")

    with (
        client.app.state.shared_knowledge_scope() as app,
        pytest.raises(SharedKnowledgeUnavailable),
    ):
        SharedKnowledgeReferences(app, Retriever()).prepare(
            user_id=reader,
            kb_id=kb_id,
            query="research",
            tools=evidence_tools(),
        )


@pytest.mark.parametrize("kind", ["detach"])
def test_history_redacts_only_withdrawn_sources_without_rewriting_stored_turns(plain_client, kind):
    client = plain_client
    owner, reader, kb_id, withdrawn, kept = shared_setup(client)

    def turn(document, content):
        citation_id = "synthetic-" + str(uuid4())
        return AgentTurn.create(
            user_content="synthetic question",
            assistant_content=content,
            citations=(
                AgentCitation(
                    citation_id,
                    "source",
                    "research_material",
                    source_kind="shared_material",
                    material_id=document["id"],
                ),
            ),
            evidence_ids=frozenset({citation_id}),
        )

    old = replace(
        turn(withdrawn, "synthetic withdrawn answer"),
        tool_summary=({"tool": "synthetic", "content": "withdrawn tool content"},),
    )
    original = (old, turn(kept, "synthetic retained answer"))
    revoke(client, kind, owner, reader, kb_id, UUID(withdrawn["id"]))
    with client.app.state.shared_knowledge_scope() as app:
        filtered = SharedKnowledgeReferences(app, None).filter_history(
            user_id=reader,
            kb_id=kb_id,
            turns=original,
        )
    assert "withdrawn" not in filtered[0].assistant_message.content
    assert filtered[0].assistant_message.citations == () and filtered[0].tool_summary == ()
    assert filtered[1] == original[1]
    assert old.assistant_message.content == "synthetic withdrawn answer"
    assert old.assistant_message.citations
    assert old.tool_summary[0]["content"] == "withdrawn tool content"


def test_guard_rechecks_fresh_membership_after_context_preparation(plain_client):
    client = plain_client
    owner, reader, kb_id, withdrawn, _ = shared_setup(client)
    with client.app.state.shared_knowledge_scope() as app:
        refs = SharedKnowledgeReferences(app, None)
        target = evidence_tools()
        refs.prepare(user_id=reader, kb_id=kb_id, query="research", tools=target)
        check = refs.guard(user_id=reader, kb_id=kb_id, tools=target, turns=())
        check()
        revoke(client, "detach", owner, reader, kb_id, UUID(withdrawn["id"]))
        with pytest.raises(SharedKnowledgeUnavailable):
            check()
