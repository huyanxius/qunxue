"""The HTTP, Agent and explicitly constructed worker must not swap capabilities."""

import json
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from test_agent_billing import event_data, register
from test_frontier_store import SEED

from qunxue_api.adapters.frontier_embedding import FrontierVectorIndex
from qunxue_api.adapters.frontier_models import FrontierExtractor, FrontierVerifier
from qunxue_api.adapters.frontier_sources import DisabledSourceAdapter, LocalCorpusSourceAdapter
from qunxue_api.adapters.research_agent.pydantic_runner import DeterministicKnowledgeRunner
from qunxue_api.bootstrap import create_app, create_frontier_worker


@pytest.mark.parametrize(
    ("configured", "enabled", "status"),
    [(False, False, "not_configured"), (True, False, "network_disabled"), (True, True, "ready")],
)
def test_only_authenticated_agent_can_embed_and_replay_is_free(
    unstarted_client, monkeypatch, configured, enabled, status
):
    settings = unstarted_client.app.state.settings.model_copy(
        update={
            "frontier_embedding_base_url": "https://embedding.invalid/v1" if configured else None,
            "frontier_embedding_model": "test-vector" if configured else None,
            "frontier_embedding_api_key": SecretStr("fixture-vector") if configured else None,
            "frontier_allow_model_network": enabled,
        }
    )
    app = create_app(
        settings=settings,
        database=unstarted_client.app.state.database,
        require_email_verification=False,
    )
    embedded, searches = [], []

    def embedding(request):
        embedded.append(
            (str(request.url), request.headers.get("authorization"), json.loads(request.content))
        )
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [1, 0]}]})

    app.state.frontier_vector_index.provider.transport = httpx.MockTransport(embedding)
    run = DeterministicKnowledgeRunner.run

    def use_tool(self, *, prompt, conversation, tools):
        searches.append(tools.search_frontier("社会"))
        return run(self, prompt=prompt, conversation=conversation, tools=tools)

    monkeypatch.setattr(DeterministicKnowledgeRunner, "run", use_tool)
    with TestClient(app) as client:
        app.state.frontier_store.import_seed(SEED)
        assert app.state.frontier_knowledge_links.frontier is app.state.frontier_service
        assert app.state.frontier_reading_priority.frontier is app.state.frontier_service
        for path in ("search", "summaries"):
            page = client.get(f"/api/frontier/{path}", params={"q": "社会", "limit": 2})
            assert page.status_code == 200
            assert page.json()["items"]
        headers = {"Idempotency-Key": str(uuid4())}
        request = {"message": "你好", "web_search": False}
        assert client.post("/api/agent/turns", json=request, headers=headers).status_code == 401
        assert not searches and not embedded

        register(client, "frontier@example.invalid")
        first = client.post("/api/agent/turns", json=request, headers=headers)
        assert "event: turn_completed" in first.text
        replay = client.post("/api/agent/turns", json=request, headers=headers)
        assert event_data(replay.text, "turn_started")["replayed"]
        assert len(searches) == 1 and searches[0]["embedding_status"] == status
        expected = (
            "https://embedding.invalid/v1/embeddings",
            "Bearer fixture-vector",
            {"model": "test-vector", "input": ["社会"]},
        )
        assert embedded == ([expected] if enabled else [])


def test_cli_worker_keeps_separate_roles_and_never_embeds_topic_queries(unstarted_client):
    state = unstarted_client.app.state
    roles = ("extractor", "verifier", "embedding")
    updates = {}
    for role in roles:
        updates[f"frontier_{role}_base_url"] = f"https://{role}.invalid/v1"
        updates[f"frontier_{role}_model"] = f"test-{role}"
        updates[f"frontier_{role}_api_key"] = SecretStr(f"fixture-{role}")
    settings = state.settings.model_copy(update=updates)
    store = state.frontier_store
    worker = create_frontier_worker(settings, store)
    assert isinstance(worker.extractor, FrontierExtractor)
    assert isinstance(worker.verifier, FrontierVerifier)
    assert isinstance(worker.vector_index, FrontierVectorIndex)
    assert worker.topic_service.store is store is worker.vector_index.store
    assert worker.topic_service.vector_retriever is None
    configs = (
        worker.extractor._config, worker.verifier._config, worker.vector_index.provider.config
    )
    for role, config in zip(roles, configs, strict=True):
        assert config.base_url == f"https://{role}.invalid/v1"
        assert config.api_key == f"fixture-{role}"
        assert config.model == f"test-{role}"
        assert not config.allow_network

    assert all(isinstance(src, DisabledSourceAdapter) for src in worker.sources.values())
    local = create_frontier_worker(settings, store, SEED)
    assert all(isinstance(src, LocalCorpusSourceAdapter) for src in local.sources.values())
    assert not store.list_jobs()
