"""Verify static prompt receipts where the real SDK and SQLite session meet."""

import json
from uuid import UUID, uuid4

import httpx
import pytest
import test_agent_billing as billing
from fastapi.testclient import TestClient
from sqlalchemy import event, select

from qunxue_api.adapters.research_agent import pydantic_runner
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentRunRow
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.agent_conversation import RESEARCH_TURN_PROMPTS, AgentPromptManifest

model_requests = billing.model_requests


@pytest.mark.parametrize("mode", ["base", "sft"])
def test_first_insert_matches_the_planner_retry_and_fallback_replay(
    unstarted_client, model_requests, monkeypatch, mode
):
    """One real planner correction and a 429, no credentials or outbound I/O."""
    model_requests()
    database = unstarted_client.app.state.database
    app = create_app(
        settings=billing.product_settings(
            unstarted_client,
            runtime_mode=mode,
            model_fallbacks=[
                {
                    "base_url": "https://api.deepseek.com/v1",
                    "model": "deepseek-flash",
                    "api_key": "synthetic",
                }
            ],
        ),
        database=database,
        require_email_verification=False,
    )
    seen = []
    inserts = {}

    def inserting(_mapper, _connection, row):
        assert row.idempotency_key not in inserts
        inserts[row.idempotency_key] = row.request_snapshot[AgentPromptManifest.SNAPSHOT_KEY]

    def snapshot():
        with database.session() as other:
            row = other.scalars(
                select(AgentRunRow).where(AgentRunRow.idempotency_key == active_key)
            ).one()
            manifest = AgentPromptManifest.read(row.request_snapshot)
            assert manifest is not None
            assert inserts[active_key] == {"schema": manifest.SCHEMA, "sha256": manifest.sha256}
            return row.status, UUID(row.run_id), manifest

    respond = httpx.MockTransport.handle_async_request

    async def intercept(transport, request):
        status, run_id, marker = snapshot()
        assert status == "running"
        body = json.loads(request.content)
        seen.append((run_id, marker, body))
        if body["stream"] and request.url.host == "r12.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic"}})
        response = await respond(transport, request)
        if not body["stream"] and len(seen) == 1:
            # A research result without a title/steps asks the SDK to retry.
            doc = response.json()
            call = doc["choices"][0]["message"]["tool_calls"][0]
            call["function"]["arguments"] = '{"request_type":"research"}'
            return httpx.Response(200, json=doc)
        return response

    monkeypatch.setattr(httpx.MockTransport, "handle_async_request", intercept)
    policy = pydantic_runner.PLANNING_CONTEXT
    changed = policy._replace(plan=policy.plan + "请重新给出。")
    message = "你好，合成的问候。"
    keys = [str(uuid4()), str(uuid4())]
    results = []
    with TestClient(app) as client:
        billing.register(client, "prompt-context@example.invalid")
        event.listen(AgentRunRow, "before_insert", inserting)
        try:
            for active_key, correction in zip(keys, (policy, changed), strict=True):
                monkeypatch.setattr(pydantic_runner, "PLANNING_CONTEXT", correction)
                seen.clear()
                stream = billing.turn(client, active_key, message=message, mode="deep_research")
                assert "event: turn_completed" in stream, stream
                status, run_id, manifest = snapshot()
                assert status == "completed" and len(seen) == 4
                assert all((rid, mark) == (run_id, manifest) for rid, mark, _ in seen)
                first, retry, primary, backup = [entry[2] for entry in seen]
                assert first["messages"][-1]["content"] == (
                    message
                    + "\n\n服务端规划状态："
                    + json.dumps(
                        {
                            "mode": "deep_research",
                            "research_required": False,
                            "skip_clarification": False,
                        }
                    )
                )
                assert correction.plan in json.dumps(retry["messages"], ensure_ascii=False)
                assert primary["messages"] == backup["messages"]
                assert primary["messages"][-1]["content"] == (
                    message
                    + RESEARCH_TURN_PROMPTS.conversation
                    + "\n\n<attached_materials>\n[]\n</attached_materials>"
                )
                routes = app.state.model_attempt_recorder.list_for_agent_run(run_id)
                assert len(routes) == 4 and sum(row.fallback for row in routes) == 1
                assert any(row.failure_code == "model_rate_limited" for row in routes)
                assert manifest.sha256 not in stream
                assert AgentPromptManifest.SNAPSHOT_KEY not in stream
                results.append((run_id, manifest, first, retry, primary, backup))

            before = billing.billing_rows(client), billing.wallet(client)
            seen.clear()
            for active_key, saved in zip(keys, results, strict=True):
                replay = billing.turn(client, active_key, message=message, mode="deep_research")
                assert billing.event_data(replay, "turn_started")["replayed"] is True
                assert snapshot() == ("completed", *saved[:2])
                assert not seen
            assert len(inserts) == 2
            assert before == (billing.billing_rows(client), billing.wallet(client))
        finally:
            event.remove(AgentRunRow, "before_insert", inserting)

    old, new = results
    assert old[1] != new[1]
    assert old[2] == new[2] and old[4:] == new[4:]
    original = json.dumps(old[3], ensure_ascii=False)
    assert original.count(policy.plan) == 1
    assert original.replace(policy.plan, changed.plan) == json.dumps(new[3], ensure_ascii=False)
