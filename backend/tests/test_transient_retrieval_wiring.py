"""Authorized document caches must not depend on an observable method signature."""

from uuid import UUID, uuid4

import pytest
from test_agent_file_attachments import register, upload
from test_shared_knowledge_api import create_library
from test_shared_knowledge_api import upload as upload_course

from qunxue_api.adapters.research_agent.reranker import RerankScore
from qunxue_api.adapters.retrieval import (
    HybridRetriever,
    SqliteRetrievalIndex,
)
from qunxue_api.modules.shared_knowledge import SharedKnowledgeUnavailable


def test_legacy_search_can_rank_but_cannot_opt_in_by_argument_name():
    from qunxue_api.adapters.retrieval import HybridRetrievalResult, bind_transient_search

    expected = HybridRetrievalResult("test", "lexical", "none", None, None, ())

    class PlainReader:
        def search_chunks(self, *, query, chunks, limit, vector_cache=None):
            assert vector_cache is None
            assert (query, chunks, limit) == ("query", (), 1)
            return expected

    def forbidden():
        pytest.fail("plain readers cannot access a request-scoped vector cache")

    assert bind_transient_search(None, cache_factory=forbidden) is None
    reader = PlainReader()
    search = bind_transient_search(reader, cache_factory=forbidden)
    assert search is not None
    assert search(query="query", chunks=(), limit=1) is expected


@pytest.mark.parametrize("shared", [False, True], ids=["personal", "course"])
def test_wrapped_hybrid_reuses_only_authorized_vectors_by_model(client, tmp_path, shared):
    state = client.app.state
    owner = register(client)
    notes = ("紫藤标记：参与夜间互助。", "小樽标记：社区活动。")
    unselected = "不属于本次检索的文件"
    kb_id, task, selected = None, None, ()
    if shared:
        library = create_library(client)
        kb_id = UUID(library["id"])
        for i, note in enumerate(notes):
            upload_course(client, library["id"], note, filename=f"课堂{i}.txt")
        upload_course(client, create_library(client)["id"], unselected)
    else:
        rows = [upload(client, note) for note in notes]
        upload(client, unselected)
        task = UUID(rows[0]["task_id"])
        selected = tuple(UUID(row["material_id"]) for row in rows)

    embedded = []
    queries = []
    reranked = []

    class LocalEmbedder:
        def embed_query(self, text):
            queries.append(text)
            return [1.0, 0.0]

        def embed_documents(self, texts):
            assert sorted(texts) == sorted(notes)
            embedded.append(len(texts))
            return [[1.0, 0.0] if t == notes[0] else [0.0, 1.0] for t in texts]

    class LocalReranker:
        def rerank(self, *, query, documents, top_n):
            assert not any(unselected in text for text in documents)
            reranked.append(len(documents))
            return tuple(
                RerankScore(index=i, score=0.99 if "紫藤" in text else 0.65)
                for i, text in enumerate(documents)
            )

    class InstrumentedHybrid(HybridRetriever):
        def search_chunks(self, **options):
            return super().search_chunks(**options)

    def search(user_id):
        with state.disciplinary_agent_scope() as agent:
            tools = agent._tools_factory()
            if kb_id is not None:
                return agent._shared_references.prepare(
                    user_id=user_id, kb_id=kb_id, query="夜间互助", tools=tools
                )
            assert task is not None
            tools.pin_research_material_scope(
                user_id=user_id, task_id=task, material_ids=selected
            )
            tools.bind_agent_context(
                user_id=user_id, task_id=task, conversation_id=uuid4(), agent_run_id=uuid4()
            )
            return tools.search_research_materials("夜间互助", limit=1)

    citations = []
    for model in ("model-a", "model-a", "model-b"):
        # Reopen the actual application scope; no process cache or live model.
        state.knowledge_retriever = InstrumentedHybrid(
            index=SqliteRetrievalIndex(tmp_path / "unused.db"),
            embedder=LocalEmbedder(),
            embedding_model=model,
            chunk_schema_version="1",
            reranker=LocalReranker(),
            reranker_model="local",
            min_rerank_score=0.01,
        )
        hits = search(owner)
        assert len(hits) == (2 if shared else 1)
        assert all(unselected not in hit["excerpt"] for hit in hits)
        citations.append(tuple(hit["citation_id"] for hit in hits))
    assert citations[0] == citations[1] == citations[2]
    with pytest.raises(SharedKnowledgeUnavailable if shared else ValueError):
        search(register(client))
    assert embedded == [2, 2]
    assert queries == ["夜间互助"] * 3
    assert reranked == [2, 2, 2]
