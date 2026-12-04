"""Verify Roadshow provenance against ordinary HTTP, SQLite and an offline model transport."""

import hashlib
import json
from uuid import UUID, uuid4

import pytest
import test_agent_billing as billing
from fastapi.testclient import TestClient

from qunxue_api.adapters.research_agent.pydantic_runner import DeterministicKnowledgeRunner
from qunxue_api.adapters.research_agent.roadshow_runner import RoadshowRunner
from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.modules.agent_conversation import AgentPromptManifest

# Reuse the existing #552 transport, which rejects every non-MockTransport request.
model_requests = billing.model_requests
make_agent = billing.make_agent

SCRIPTED_KEYWORD = "人口流动"


@pytest.fixture
def roadshow_switch(monkeypatch):
    switch = {
        "wrapped": False,
        "enabled": True,
        "user_id": None,
    }

    def wrap(cls, runtime):
        if not switch["wrapped"]:
            return runtime
        config = {
            "enabled": switch["enabled"],
            "user_id": switch["user_id"],
            "cases": [
                {
                    "keywords": [SCRIPTED_KEYWORD],
                    "title": "测试展演",
                    "question": "切入哪个方面？",
                    "options": ["迁移"],
                }
            ],
        }
        return cls(runtime, config)

    monkeypatch.setattr(RoadshowRunner, "wrap", classmethod(wrap))
    return switch


def _persisted(app, user, key):
    with app.state.database.session() as session:
        row = SqliteConversationRepository(session).find_run(
            user_id=UUID(user), idempotency_key=key
        )
    assert row is not None
    return row


def _manifest(row):
    return AgentPromptManifest.read(row.request_snapshot)


def _turn(client, key, **payload):
    response = client.post(
        "/api/agent/turns",
        headers={"Idempotency-Key": key},
        json={"message": "你好", **payload},
    )
    assert response.status_code == 200
    metadata_exposed = AgentPromptManifest.SNAPSHOT_KEY in response.text
    assert not metadata_exposed
    return response.text


def _payload_digest(payload):
    normalized = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(normalized.encode()).hexdigest()


def test_first_conversation_records_standard_recipe_before_both_model_calls(
    make_agent, model_requests, roadshow_switch
):
    app = make_agent()
    observations = []
    key = None

    def before_reply(payload):
        run = _persisted(app, user, key)
        assert run.status == "running"
        observations.append((run.run_id, _manifest(run), _payload_digest(payload)))

    requests = model_requests(before_reply=before_reply)
    with TestClient(app) as client, TestClient(app) as other_client:
        user = billing.register(client, "roadshow-provenance-actor@example.com")
        other = billing.register(other_client, "roadshow-provenance-owner@example.com")
        assert other != user
        seen_conversations = set()
        receipts = []

        for wrapped, enabled, owner in (
            (False, True, user),
            (True, False, user),  # Disabled for this very account.
            (True, True, other),  # Enabled, but not for the authenticated caller.
        ):
            roadshow_switch.update(wrapped=wrapped, enabled=enabled, user_id=owner)
            key = str(uuid4())
            offset = len(requests)
            observations.clear()
            stream = _turn(client, key)
            row = _persisted(app, user, key)

            assert row.status == "completed"
            assert row.conversation_id not in seen_conversations
            seen_conversations.add(row.conversation_id)
            assert len(requests) - offset == 2
            assert len(observations) == 2
            assert [request["stream"] for request in requests[offset:]] == [False, True]
            assert all(run_id == row.run_id for run_id, _, _ in observations)
            manifests = [_manifest(row), *(manifest for _, manifest, _ in observations)]
            digests = [digest for _, _, digest in observations]
            receipts.append((manifests, digests))
            assert billing.event_data(stream, "turn_started")["run_id"] == str(row.run_id)

            current = client.get(f"/api/agent/conversations/{row.conversation_id}")
            assert current.status_code == 200
            saved_manifest = manifests[0]
            metadata_exposed = AgentPromptManifest.SNAPSHOT_KEY in current.text or (
                saved_manifest is not None and saved_manifest.sha256 in current.text
            )
            assert not metadata_exposed
            replay = _turn(client, key)
            assert len(requests) - offset == 2
            assert billing.event_data(replay, "turn_started")["run_id"] == str(row.run_id)
            assert _manifest(_persisted(app, user, key)) == saved_manifest

        assert all(digests == receipts[0][1] for _, digests in receipts)
        reference = receipts[0][0][0]
        assert reference is not None
        coverage = [[manifest is not None for manifest in manifests] for manifests, _ in receipts]
        assert coverage == [[True, True, True]] * 3
        assert all(manifests == [reference] * 3 for manifests, _ in receipts)


def test_ambiguous_owner_existing_conversation_and_old_key_remain_unknown(
    make_agent, model_requests, roadshow_switch
):
    requests = model_requests()
    app = make_agent()
    with TestClient(app) as client:
        user = billing.register(client, "roadshow-provenance-controls@example.com")
        roadshow_switch.update(wrapped=True, enabled=True, user_id=user)

        owner_key = str(uuid4())
        _turn(client, owner_key)
        owner_run = _persisted(app, user, owner_key)
        assert owner_run.status == "completed"
        assert _manifest(owner_run) is None
        assert len(requests) == 2

        scripted_key = str(uuid4())
        _turn(client, scripted_key, message=SCRIPTED_KEYWORD)
        scripted_run = _persisted(app, user, scripted_key)
        assert scripted_run.status == "awaiting_clarification"
        assert _manifest(scripted_run) is None
        assert len(requests) == 2

        roadshow_switch["enabled"] = False
        replay = _turn(client, owner_key)
        assert billing.event_data(replay, "turn_started")["run_id"] == str(owner_run.run_id)
        assert _manifest(_persisted(app, user, owner_key)) is None
        assert len(requests) == 2

        existing_key = str(uuid4())
        _turn(client, existing_key, conversation_id=str(owner_run.conversation_id))
        existing_run = _persisted(app, user, existing_key)
        assert existing_run.status == "completed"
        assert existing_run.conversation_id == owner_run.conversation_id
        assert existing_run.run_id != owner_run.run_id
        assert _manifest(existing_run) is None
        assert len(requests) == 4

        # A different spelling of the same account, or an invalid owner, is
        # not proof that a configured script belongs to another account.
        for uncertain_owner in (user.upper(), "None"):
            roadshow_switch.update(enabled=True, user_id=uncertain_owner)
            key = str(uuid4())
            _turn(client, key)
            uncertain_run = _persisted(app, user, key)
            assert uncertain_run.status == "completed"
            assert _manifest(uncertain_run) is None
        assert len(requests) == 8


def test_wrapped_mock_remains_unknown_even_when_script_is_disabled(
    make_agent, model_requests, roadshow_switch, monkeypatch
):
    requests = model_requests()

    def unsupported_recipe(_):
        pytest.fail("A nonstandard fallback cannot supply provenance")

    monkeypatch.setattr(
        DeterministicKnowledgeRunner, "initial_prompt_manifest", unsupported_recipe, raising=False
    )
    app = make_agent(runtime_mode="mock", model_api_key=None)
    with TestClient(app) as client:
        user = billing.register(client, "roadshow-provenance-mock@example.com")
        roadshow_switch.update(wrapped=True, enabled=False, user_id=user)
        key = str(uuid4())
        _turn(client, key)
        row = _persisted(app, user, key)
        assert row.status == "completed"
        assert _manifest(row) is None
        assert not requests
