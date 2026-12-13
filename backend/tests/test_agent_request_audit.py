"""Offline reconciliation against synthetic production-mode SDK/SSE and SQLite."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from test_agent_billing import event_data, product_settings, register
from test_agent_billing import model_requests as model_requests

from qunxue_api.bootstrap import create_app


@pytest.fixture
def audit(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from scripts import inspect_agent_request

    return inspect_agent_request


def _app(unstarted_client, *fallbacks, **settings):
    app = create_app(
        settings=product_settings(unstarted_client, model_fallbacks=list(fallbacks), **settings),
        database=unstarted_client.app.state.database,
        require_email_verification=False,
    )
    app.state.billing_operations.runtime.clock = lambda: datetime(2026, 12, 13, 12, tzinfo=UTC)
    return app


def _post(client, key, payload, event):
    response = client.post("/api/agent/turns", headers={"Idempotency-Key": key}, json=payload)
    assert response.status_code == 200 and f"event: {event}\n" in response.text
    return response.headers["x-request-id"], event_data(response.text, "turn_started")


def _copy(app, tmp_path):
    # Take a consistent, isolated backup of this test's synthetic database only.
    path = Path(app.state.database.engine.url.database)
    assert path.resolve() == (tmp_path / "test.db").resolve()
    out = tmp_path / "synthetic #1.db"
    with (
        closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as source,
        closing(sqlite3.connect(out)) as target,
    ):
        source.backup(target)
    return out


@pytest.fixture
def fallback(unstarted_client, model_requests, tmp_path, monkeypatch):
    model_requests(usage_tokens=(900, 90))
    respond = httpx.MockTransport.handle_async_request

    async def inject(self, request):
        if json.loads(request.content)["stream"] and request.url.host == "r12.invalid":
            return httpx.Response(429, json={"error": {"message": "synthetic-private"}})
        return await respond(self, request)

    monkeypatch.setattr(httpx.MockTransport, "handle_async_request", inject)
    app = _app(unstarted_client, {
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-flash",
        "api_key": "synthetic",
    })
    with TestClient(app) as client:
        user = register(client, "audit@example.invalid")
        key, payload = str(uuid4()), {"message": "你好 synthetic-private"}
        rid, turn = _post(client, key, payload, "turn_completed")
        replay, old = _post(client, key, payload, "turn_completed")
        assert old["replayed"] and old["run_id"] == turn["run_id"]
        return _copy(app, tmp_path), rid, replay, user, turn["run_id"]


def test_fallback_reconciles_three_not_five_attempts_and_no_replay(audit, fallback, capsys):
    source, rid, replay, user, run = fallback
    with closing(sqlite3.connect(source)) as db:
        assert db.execute("""
            SELECT COUNT(*), SUM(m.attempt_id=b.attempt_id)
            FROM model_route_attempts m JOIN billing_attempts b
            ON m.agent_run_id=b.run_id AND m.route_id=b.route_id
        """).fetchone() == (5, 0)

    before = source.stat().st_mtime_ns, source.read_bytes(), set(source.parent.iterdir())
    args = ["--snapshot", str(source), "--request-id"]
    assert audit.main([*args, rid]) == 0
    output = capsys.readouterr().out
    assert not any(v in output for v in (user, rid, run, "synthetic", "r12", "deepseek", "audit"))
    result = json.loads(output)
    assert set(result) == {
        "status", "operation", "run_status", "run_attempts", "request_attempts", "unknown_usage",
        "operation_charged_points", "operation_credit_pico", "exempt", "points",
    }
    assert all(set(item) == {
        "requested", "route", "number", "success", "failure", "fallback", "billable",
        "reference_pico_usd",
    } for item in result["run_attempts"])
    assert result["status"] == "reconciled"
    assert result["operation_credit_pico"] == "40446000000000"
    assert [a["failure"] for a in result["run_attempts"]] == [None, "model_rate_limited", None]
    assert result["request_attempts"] == 3 and result["unknown_usage"] == 1
    assert result["operation_charged_points"] == result["points"]["account_net_points"] == 40
    assert [(a["route"], a["number"], a["fallback"], a["billable"], a["reference_pico_usd"])
            for a in result["run_attempts"]] == [
        (1, 1, False, True, 5_400_000_000),
        (2, 1, False, False, None),
        (2, 2, True, True, 378_000_000),
    ]
    assert audit.main([*args, replay]) == 2
    assert json.loads(capsys.readouterr().out) == {
        "status": "unresolved", "reason": "request_unlinked",
    }
    assert (source.stat().st_mtime_ns, source.read_bytes(), set(source.parent.iterdir())) == before


def test_retry_keeps_attempts_separate_from_run_charge(
    unstarted_client, model_requests, tmp_path, audit
):
    failures = []

    def fail(payload):
        if payload["stream"] and not failures:
            failures.append(True)
            raise httpx.ReadTimeout("synthetic-private")

    calls = model_requests(usage_tokens=(900, 90), before_reply=fail)
    app = _app(unstarted_client)
    with TestClient(app) as client:
        register(client, "retry@example.invalid")
        key, payload = str(uuid4()), {"message": "你好"}
        first, failed = _post(client, key, payload, "turn_failed")
        second, completed = _post(client, key, payload, "turn_completed")
        assert failed["run_id"] == completed["run_id"] and len(calls) == 4
        source = _copy(app, tmp_path)
    for request, first_pair in [(first, True), (second, False)]:
        result = audit.inspect_snapshot(source, request)
        assert result["status"] == "reconciled", result
        assert result["request_attempts"] == 2 and result["unknown_usage"] == 1
        rows = result["run_attempts"]
        assert [a["requested"] for a in rows] == [first_pair] * 2 + [not first_pair] * 2
        assert [a["billable"] for a in rows] == [False, False, True, True]
        assert result["operation_charged_points"] == result["points"]["run_net_points"] == 75


def test_account_carry_and_refund_survive_second_failure(
    unstarted_client, model_requests, tmp_path, audit
):
    calls = model_requests(usage_tokens=(900, 90))
    app = _app(unstarted_client)
    with TestClient(app) as client:
        register(client, "carry@example.invalid")
        key = str(uuid4())
        pending = {"message": "研究人口流动", "mode": "deep_research"}
        first, run = _post(client, key, pending, "research_waiting")
        waiting = audit.inspect_snapshot(_copy(app, tmp_path), first)
        assert waiting["status"] == "reconciled", waiting
        assert waiting["operation"] == "paused" and waiting["operation_charged_points"] == 37
        second, _ = _post(client, str(uuid4()), {"message": "你好"}, "turn_completed")
        confirm = dict(
            pending, conversation_id=run["conversation_id"],
            deep_research_run_id=run["run_id"], deep_research_action="confirm",
        )
        for _ in range(2):
            _, error = _post(client, key, confirm, "turn_failed")
            assert error["run_id"] == run["run_id"]
        assert len(calls) == 3 and client.get("/api/account/credits").json()["balance"] == 925
        source = _copy(app, tmp_path)
    failed = audit.inspect_snapshot(source, first)
    other = audit.inspect_snapshot(source, second)
    assert failed["status"] == other["status"] == "reconciled", (failed, other)
    assert failed["operation_charged_points"] == 0 and failed["operation"] == "error"
    assert failed["points"] == {
        "run_debits": 37, "run_refunds": 38, "run_net_points": -1, "account_net_points": 75,
    }
    assert other["operation_charged_points"] == other["points"]["run_net_points"] == 76
    assert other["points"]["account_net_points"] == 75


def test_unresolved_instead_of_guessing_on_missing_or_conflicting_records(
    audit, fallback, tmp_path
):
    source, rid, *_ = fallback
    original = source.read_bytes()
    suspect = tmp_path / "isolated.db"
    changes = [
        ("DROP TABLE billing_precision", "missing_table"),
        ("UPDATE alembic_version SET version_num='20991231_9999'", "unsupported_schema"),
        ("UPDATE alembic_version SET version_num='20261002_0463'", "unsupported_schema"),
        ("ALTER TABLE billing_attempts DROP COLUMN endpoint_id", "invalid_snapshot"),
        ("DELETE FROM agent_runs", "missing_run"),
        ("UPDATE model_route_attempts SET agent_run_id='other' WHERE fallback=1",
         "ambiguous_request"),
        ("DELETE FROM billing_operations", "missing_operation"),
        ("UPDATE agent_conversations SET user_id='other'", "owner_mismatch"),
        ("UPDATE billing_operations SET hold_points=1", "unsettled_operation"),
        ("DELETE FROM billing_attempts WHERE billable=0", "missing_receipt"),
        ("DELETE FROM model_route_attempts WHERE fallback=1", "missing_model_attempt"),
        ("UPDATE billing_attempts SET endpoint_id='same'", "ambiguous_attempt"),
        ("UPDATE model_route_attempts SET trace_id=request_id", "ambiguous_trace"),
        ("UPDATE model_route_attempts SET attempt_number=4 WHERE fallback=1",
         "invalid_route_order"),
        ("UPDATE model_route_attempts SET input_tokens=888 WHERE success=1", "attempt_mismatch"),
        ("UPDATE billing_attempts SET billable=1 WHERE outcome='error'", "attempt_mismatch"),
        ("UPDATE billing_attempts SET reference_cost_pico=0 WHERE usage_state='unknown'",
         "unknown_usage"),
        ("UPDATE billing_attempts SET price_json=json_set(price_json,'$.version','wrong')",
         "policy_mismatch"),
        ("UPDATE billing_attempts SET reserved_cost_pico=1", "reservation_mismatch"),
        ("UPDATE billing_attempts SET reference_cost_pico=0 WHERE billable=1", "price_mismatch"),
        ("UPDATE billing_attempts SET returned_model='wrong' WHERE billable=1", "tariff_mismatch"),
        ("UPDATE billing_attempts SET price_json='synthetic-private'", "invalid_snapshot"),
        ("UPDATE billing_operations SET credit_pico='0'", "credit_mismatch"),
        ("UPDATE billing_operations SET credit_pico='1e500000000'", "invalid_credit"),
        ("UPDATE credit_ledger SET points=-39,balance_after=961 WHERE kind='usage'",
         "posting_mismatch"),
        ("DELETE FROM credit_ledger WHERE kind='usage'", "missing_posting"),
        ("DELETE FROM credit_accounts", "missing_account"),
        ("UPDATE credit_accounts SET balance=999", "account_balance_mismatch"),
        ("DELETE FROM billing_precision", "precision_mismatch"),
    ]
    for update, reason in changes:
        suspect.write_bytes(original)
        with closing(sqlite3.connect(suspect)) as db:
            schema = db.execute("PRAGMA schema_version").fetchone()
            db.execute(update)
            assert db.total_changes or db.execute("PRAGMA schema_version").fetchone() != schema
            db.commit()
        assert audit.inspect_snapshot(suspect, rid) == {
            "status": "unresolved", "reason": reason,
        }, update


def test_refuses_missing_active_or_changing_snapshots(audit, fallback, tmp_path, monkeypatch):
    source, rid, *_ = fallback
    missing = tmp_path / "missing.db"
    assert audit.inspect_snapshot(missing, rid)["reason"] == "invalid_snapshot"
    assert not missing.exists()
    assert audit.inspect_snapshot(source, "invalid")["reason"] == "invalid_request_id"
    for name in ("-wal", "-shm", "-journal"):
        sidecar = source.with_name(source.name + name)
        sidecar.touch()
        assert audit.inspect_snapshot(source, rid)["reason"] == "active_snapshot"
        sidecar.unlink()
    original = audit._inspect

    def changed(db, request):
        assert db.execute("PRAGMA query_only").fetchone()[0] == 1
        assert db.execute("PRAGMA trusted_schema").fetchone()[0] == 0
        reads = set()

        def record(action, table, column, *_):
            if action == sqlite3.SQLITE_READ:
                reads.add((table, column))
            return sqlite3.SQLITE_OK

        db.set_authorizer(record)
        result = original(db, request)
        assert {t for t, _ in reads} <= {
            "sqlite_master", "sqlite_schema", "alembic_version", "model_route_attempts",
            "agent_runs", "agent_conversations", "billing_operations", "billing_attempts",
            "billing_precision", "credit_accounts", "credit_ledger",
        }
        assert not {c for _, c in reads} & {
            "raw_usage_json", "fingerprint", "idempotency_key", "lease_token", "title", "body",
            "request_hash", "provider_response_id", "content", "text", "api_key",
        }
        source.rename(missing)
        source.write_bytes(missing.read_bytes())
        return result

    monkeypatch.setattr(audit, "_inspect", changed)
    assert audit.inspect_snapshot(source, rid) == {
        "status": "unresolved", "reason": "changed_snapshot",
    }


def test_exempt_operation_has_priced_work_without_an_account_debit(
    unstarted_client, model_requests, tmp_path, audit
):
    model_requests(usage_tokens=(900, 90))
    app = _app(
        unstarted_client,
        account_initial_admin_email="admin@example.com",
        account_initial_admin_password="synthetic-admin-passphrase",
    )
    with TestClient(app) as client:
        login = client.post(
            "/api/session/login",
            headers={"Idempotency-Key": str(uuid4())},
            json={"email": "admin@example.com", "password": "synthetic-admin-passphrase"},
        )
        assert login.status_code == 200
        rid, _ = _post(client, str(uuid4()), {"message": "你好"}, "turn_completed")
        source = _copy(app, tmp_path)
    result = audit.inspect_snapshot(source, rid)
    assert result["status"] == "reconciled", result
    assert result["exempt"] and result["operation_credit_pico"] == "75600000000000"
    assert result["operation_charged_points"] == result["points"]["account_net_points"] == 0
