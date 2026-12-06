"""Offline product-route checks; auth, M4 rendering, and 0464 are not mocked."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Barrier
from uuid import uuid4

import pytest
import test_agent_theory_chat_confirmation as legacy
import test_agent_theory_plan_presentation as projection
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select, text, update
from test_shared_knowledge_api import create_library, mutation, upload

from qunxue_api.adapters.sqlite.agent_conversation_model import (
    AgentConversationRow,
    AgentMessageRow,
    AgentRunRow,
)
from qunxue_api.adapters.sqlite.agent_theory_plan_confirmation_receipt_model import (
    agent_theory_plan_confirmation_receipts as receipts,
)
from qunxue_api.adapters.sqlite.agent_theory_presentation import _SNAPSHOT_KEY
from qunxue_api.adapters.sqlite.identity_model import UserSessionRow
from qunxue_api.adapters.sqlite.knowledge_catalog_model import KnowledgeReleaseRow
from qunxue_api.adapters.sqlite.theory_matching_model import MatchRunRow

_FIELD = "theory_plan_presentation"
_ORIGIN = "http://127.0.0.1"


def local_client(app, **kw):
    return TestClient(app, base_url=_ORIGIN, client=("127.0.0.1", 50000), **kw)


@pytest.fixture
def chat(client, monkeypatch):
    with local_client(client.app) as local:
        yield projection.chat.__wrapped__(local, monkeypatch)


@pytest.fixture
def enabled_chat(chat, monkeypatch):
    monkeypatch.setattr(
        chat[0].app.state.settings, "agent_theory_plan_confirmation_receipts_enabled", True
    )
    return chat


def paths(chat):
    client, _, conversation, _ = chat
    response = client.get(f"/api/agent/conversations/{conversation}")
    assert response.status_code == 200
    task = response.json()["task_id"]
    assert task is not None
    base = f"/api/agent/conversations/{conversation}/theory-plan-confirmation-receipts"
    return base, task


def display(chat, monkeypatch, name):
    stream, calls = projection._stream(chat, monkeypatch, key=name, propose=True)
    assert calls == 2
    return projection._complete(stream)[_FIELD]


def issue(client, base, task, shown, key, *, origin=_ORIGIN):
    headers = {"Idempotency-Key": key}
    if origin is not None:
        headers["Origin"] = origin
    return client.post(
        base, json={"task_id": task, "message": "确认", "shown": shown}, headers=headers
    )


def revoke(client, base, task, receipt_id):
    return client.post(
        f"{base}/{receipt_id}/revoke", json={"task_id": task},
        headers={"Origin": _ORIGIN, "Idempotency-Key": "proof-revoke-idempotency"}
    )


def check_error(response, status, code):
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    err = response.json()["error"]
    assert err["code"] == code
    assert err["trace_id"] == response.headers["x-request-id"]
    assert "proposal_hash" not in response.text
    return err


def db_counts(app):
    with app.state.database.engine.connect() as connection:
        version = connection.scalar(text("SELECT version_num FROM alembic_version"))
        assert version == "20261129_0464"
        return (
            connection.scalar(select(func.count()).select_from(receipts)),
            connection.scalar(
                select(func.count()).select_from(receipts).where(receipts.c.revoked_at.is_not(None))
            ),
            connection.scalar(text("SELECT count(*) FROM confirmed_theory_plans")),
        )


def test_default_off_is_explicit_and_ordinary_chat_remains(chat, monkeypatch):
    client = chat[0]
    base, task = paths(chat)
    shown = display(chat, monkeypatch, "default-off")
    capability = client.get(base + "/capability", params={"task_id": task})
    assert capability.json() == {"enabled": False}
    assert capability.headers["cache-control"] == "no-store"
    check_error(issue(client, base, task, shown, "proof-default-off"), 404, "not_found")
    check_error(client.post(base, content="not-json"), 404, "not_found")
    check_error(revoke(client, base, task, str(uuid4())), 404, "not_found")
    events, calls = projection._stream(
        chat, monkeypatch, key="off-ordinary", extra={"message": "确认"},
        answer="这里仍是原来的普通对话。",
    )
    assert calls == 1
    assert projection._complete(events)["assistant"]["content"] == "这里仍是原来的普通对话。"
    assert db_counts(client.app) == (0, 0, 0)


def test_authentication_and_positive_same_origin_before_receipt(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "auth-only")
    capability = client.get(base + "/capability", params={"task_id": task})
    assert capability.status_code == 200
    assert capability.json() == {"enabled": True}
    assert capability.headers["cache-control"] == "no-store"
    with local_client(client.app) as other:
        check_error(
            other.get(base + "/capability", params={"task_id": task}), 401, "unauthenticated"
        )
        check_error(issue(other, base, task, shown, "proof-anonymous"), 401, "unauthenticated")
        registered = other.post(
            "/api/session/register",
            json={"email": "other-r32b@example.com", "password": "synthetic-password"},
            headers={"Idempotency-Key": "proof-other-account"},
        )
        assert registered.status_code == 201
        check_error(other.get(base + "/capability", params={"task_id": task}), 404, "not_found")
        check_error(issue(other, base, task, shown, "proof-other-scope"), 404, "not_found")
        check_error(revoke(other, base, task, str(uuid4())), 404, "not_found")
    check_error(issue(client, base, str(uuid4()), shown, "proof-wrong-task"), 404, "not_found")
    check_error(
        issue(client, base, task, shown, "proof-origin-absent", origin=None), 403, "forbidden"
    )
    check_error(issue(
        client, base, task, shown, "proof-origin-other", origin="https://untrusted.example.invalid"
    ), 403, "forbidden")
    # A configured dev/cross-origin host can pass the legacy global CSRF
    # middleware; this receipt-specific write still requires the exact receiver.
    check_error(issue(
        client, base, task, shown, "proof-origin-configured", origin="http://localhost:5173"
    ), 403, "forbidden")
    check_error(client.post(
        base, content="approval cannot come from an HTML form",
        headers={"Origin": _ORIGIN, "Content-Type": "text/plain"},
    ), 415, "validation_error")
    for body in (
        {"task_id": task, "message": "我还没有确认", "shown": shown},
        {"task_id": task, "message": "确认", "shown": shown, "user_id": str(uuid4())},
        {"task_id": task, "message": "确认", "shown": {
            **shown, "match_snapshot_version": str(shown["match_snapshot_version"]),
        }},
    ):
        check_error(client.post(
            base, json=body, headers={"Origin": _ORIGIN, "Idempotency-Key": "proof-structure"},
        ), 422, "validation_error")
    assert db_counts(client.app) == (0, 0, 0)


def test_explicit_flag_cannot_activate_public_or_model_backed_ingress(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "activation-restriction")
    actor_cookie = client.cookies.get(client.app.state.settings.session_cookie_name)
    assert actor_cookie is not None
    authenticated = {client.app.state.settings.session_cookie_name: actor_cookie}
    target = "https://nonloopback-preview.example.invalid"
    with TestClient(
        client.app, base_url=target, client=("127.0.0.1", 50000), cookies=authenticated,
    ) as public_target:
        cap = public_target.get(base + "/capability", params={"task_id": task})
        assert cap.status_code == 200 and cap.json() == {"enabled": False}
        check_error(issue(
            public_target, base, task, shown, "proof-nonloopback-target", origin=target
        ), 404, "not_found")
    with TestClient(
        client.app, base_url=_ORIGIN, client=("192.0.2.4", 50000), cookies=authenticated,
    ) as public_peer:
        cap = public_peer.get(base + "/capability", params={"task_id": task})
        assert cap.status_code == 200 and cap.json() == {"enabled": False}
        check_error(issue(
            public_peer, base, task, shown, "proof-nonloopback-peer",
        ), 404, "not_found")
    for runtime in ("base", "sft"):
        monkeypatch.setattr(client.app.state.settings, "runtime_mode", runtime)
        cap = client.get(base + "/capability", params={"task_id": task})
        assert cap.status_code == 200 and cap.json() == {"enabled": False}
        check_error(issue(
            client, base, task, shown, "proof-model-runtime-" + runtime,
        ), 404, "not_found")
    assert db_counts(client.app) == (0, 0, 0)


def test_two_visible_versions_never_fall_back_or_write_formal_plan(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    a = display(enabled_chat, monkeypatch, "tab-a")
    b = display(enabled_chat, monkeypatch, "tab-b")
    assert a["match_snapshot_version"] == b["match_snapshot_version"]
    assert a["proposal_id"] != b["proposal_id"]

    def no_model():
        raise AssertionError("a receipt operation must not invoke the legacy Agent")

    with monkeypatch.context() as mp:
        mp.setattr(client.app.state, "disciplinary_agent_scope", no_model)
        check_error(issue(client, base, task, a, "proof-stale-a"), 409, "conflict")
        for field, value in (
            ("proposal_id", str(uuid4())),
            ("proposal_hash", "sha256:" + "0" * 64),
            ("source_run_id", str(uuid4())),
            ("source_turn_id", str(uuid4())),
            ("match_run_id", str(uuid4())),
            ("match_snapshot_version", b["match_snapshot_version"] + 1),
            ("knowledge_release_id", "not-the-released-version"),
        ):
            changed = issue(client, base, task, {**b, field: value}, "proof-change")
            check_error(changed, 409, "conflict")
        created = issue(client, base, task, b, "proof-key-for-b")
        assert created.status_code == 201, created.text
        record = created.json()
        assert set(record) == {"receipt_id", "confirmed_at", "revoked_at"}
        assert record["revoked_at"] is None
        again = issue(client, base, task, b, "proof-key-for-b")
        assert again.status_code == 200 and again.json() == record
        check_error(issue(client, base, task, b, "proof-second-key"), 409, "idempotency_conflict")
        assert db_counts(client.app) == (1, 0, 0)
        receipt_id = record["receipt_id"]
        revoked = revoke(client, base, task, receipt_id)
        assert revoked.status_code == 200
        assert revoked.json()["confirmed_at"] == record["confirmed_at"]
        assert revoked.json()["revoked_at"] is not None
        assert revoke(client, base, task, receipt_id).json() == revoked.json()
        check_error(issue(client, base, task, b, "proof-key-for-b"), 409, "idempotency_conflict")
        check_error(issue(client, base, task, b, "proof-third-key"), 409, "idempotency_conflict")
    assert projection._get(enabled_chat)[-1][_FIELD] == b
    assert db_counts(client.app) == (1, 1, 0)


@pytest.mark.parametrize("drift", ("match", "release", "newer-unbound", "newer-hidden"))
def test_existing_key_and_new_key_recheck_current_visible_authority(
    enabled_chat, monkeypatch, drift,
):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    a = display(enabled_chat, monkeypatch, "drift-a")
    issued = issue(client, base, task, a, "proof-drift-old")
    assert issued.status_code == 201, issued.text
    run_db = client.app.state.database
    if drift == "newer-unbound":
        events, _ = projection._stream(
            enabled_chat, monkeypatch, key="drift-c", answer="新回复没有可信的计划引用。"
        )
        assert _FIELD not in projection._complete(events)
    elif drift == "newer-hidden":
        b = display(enabled_chat, monkeypatch, "drift-b")
        with run_db.session() as db:
            db.execute(update(AgentMessageRow).where(
                AgentMessageRow.turn_id == b["source_turn_id"], AgentMessageRow.role == "assistant",
            ).values(content="原内容不再可见。"))
        visible = projection._get(enabled_chat)
        assert visible[-2][_FIELD] == a
        assert _FIELD not in visible[-1]
    else:
        with run_db.session() as db:
            if drift == "match":
                db.execute(update(MatchRunRow).where(
                    MatchRunRow.match_run_id == a["match_run_id"]
                ).values(version=MatchRunRow.version + 1))
            else:
                db.execute(update(KnowledgeReleaseRow).where(
                    KnowledgeReleaseRow.knowledge_release_id == a["knowledge_release_id"],
                ).values(content_hash="sha256:" + "1" * 64))
    check_error(issue(client, base, task, a, "proof-drift-old"), 409, "conflict")
    check_error(issue(client, base, task, a, "proof-drift-fresh"), 409, "conflict")
    assert revoke(client, base, task, issued.json()["receipt_id"]).status_code == 200
    assert db_counts(client.app) == (1, 1, 0)


def test_same_key_concurrency_serializes_and_restart_can_acknowledge(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    a = display(enabled_chat, monkeypatch, "durable")
    barrier = Barrier(2)

    def worker():
        with local_client(client.app, cookies=client.cookies) as request:
            barrier.wait(timeout=5)
            response = issue(request, base, task, a, "proof-concurrent")
            return response.status_code, response.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        out = [pool.submit(worker) for _ in range(2)]
        settled = [f.result(timeout=15) for f in out]
    assert {status for status, _ in settled} == {201, 200}, settled
    assert settled[0][1] == settled[1][1]
    restarted = projection.create_app(
        settings=client.app.state.settings,
        database=client.app.state.database,
        require_email_verification=False,
    )
    with local_client(restarted, cookies=client.cookies) as request:
        response = issue(request, base, task, a, "proof-concurrent")
    assert response.status_code == 200 and response.json() == settled[0][1]
    assert db_counts(client.app) == (1, 0, 0)


def test_revoked_session_between_authentication_and_transaction_blocks_receipt(
    enabled_chat, monkeypatch
):
    client, owner = enabled_chat[:2]
    base, task = paths(enabled_chat)
    a = display(enabled_chat, monkeypatch, "before-rotation")
    application = client.app.state.theory_plan_confirmation_application
    original = application._transaction

    @contextmanager
    def rotate(immediate):
        assert immediate
        with client.app.state.database.session(immediate=True) as db:
            db.execute(update(UserSessionRow).where(
                UserSessionRow.user_id == str(owner),
            ).values(revoked_at=datetime.now(UTC)))
        with original(immediate) as store:
            yield store

    monkeypatch.setattr(application, "_transaction", rotate)
    check_error(issue(client, base, task, a, "proof-revoked-session"), 401, "unauthenticated")
    assert db_counts(client.app) == (0, 0, 0)


def test_transaction_rolls_back_after_issuance_and_withdrawal_sql(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "atomic")
    engine = client.app.state.database.engine

    @contextmanager
    def fail_after(statement_start):
        observed = []

        def crash(_connection, _cursor, statement, _parameters, _context, _many):
            if statement.startswith(statement_start + " agent_theory_plan_confirmation_receipts"):
                observed.append(statement_start)
                raise RuntimeError("synthetic crash after receipt SQL")

        event.listen(engine, "after_cursor_execute", crash)
        try:
            yield observed
        finally:
            event.remove(engine, "after_cursor_execute", crash)

    with local_client(client.app, cookies=client.cookies, raise_server_exceptions=False) as request:
        with fail_after("INSERT INTO") as inserted:
            lost = issue(request, base, task, shown, "proof-insert-rollback")
        assert lost.status_code == 500 and inserted == ["INSERT INTO"]
        assert db_counts(client.app) == (0, 0, 0)
        good = issue(request, base, task, shown, "proof-insert-rollback")
        assert good.status_code == 201
        with fail_after("UPDATE") as updated:
            lost_revoke = revoke(request, base, task, good.json()["receipt_id"])
        assert lost_revoke.status_code == 500 and updated == ["UPDATE"]
        assert db_counts(client.app) == (1, 0, 0)
        assert revoke(request, base, task, good.json()["receipt_id"]).status_code == 200
    assert db_counts(client.app) == (1, 1, 0)


def test_no_legacy_trace_or_release_digest_on_wire(enabled_chat, monkeypatch):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "m4-actual")
    with client.app.state.database.session() as db:
        source = db.get(AgentRunRow, shown["source_run_id"])
        assert any(item.get("tool") == "propose_theory_plan" for item in source.tool_summary)
        source.request_snapshot = {
            key: value for key, value in source.request_snapshot.items() if key != _SNAPSHOT_KEY
        }
    historical = projection._get(enabled_chat)
    assert _FIELD not in historical[-1]
    check_error(issue(client, base, task, shown, "proof-legacy-trace"), 409, "conflict")
    assert db_counts(client.app) == (0, 0, 0)


def test_a_new_live_run_denies_using_a_previous_render_until_it_is_no_longer_live(
    enabled_chat, monkeypatch
):
    client, owner, conversation, _ = enabled_chat
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "before-next-live-run")
    now = datetime.now(UTC)
    next_run = str(uuid4())
    with client.app.state.database.session() as db:
        db.add(AgentRunRow(
            run_id=next_run, conversation_id=str(conversation), user_id=str(owner),
            idempotency_key="synthetic-live-later-run", status="running", provider="mock",
            model="synthetic", started_at=now, lease_expires_at=now + timedelta(minutes=1),
        ))
    check_error(issue(client, base, task, shown, "proof-newer-live"), 409, "conflict")
    with client.app.state.database.session() as db:
        db.execute(update(AgentRunRow).where(
            AgentRunRow.run_id == next_run,
        ).values(lease_expires_at=now - timedelta(minutes=1)))
    assert issue(client, base, task, shown, "proof-newer-live").status_code == 201
    assert db_counts(client.app) == (1, 0, 0)


def test_real_material_change_denies_replay_under_current_evidence_policy(
    enabled_chat, monkeypatch
):
    client = enabled_chat[0]
    base, task = paths(enabled_chat)
    shown = display(enabled_chat, monkeypatch, "before-material-drift")
    created = issue(client, base, task, shown, "proof-material-fence")
    assert created.status_code == 201
    uploaded = client.post(
        f"/api/research-tasks/{task}/materials",
        data={"material_kind": "field_note"},
        files={"file": ("synthetic.txt", b"synthetic research notes", "text/plain")},
        headers={"Idempotency-Key": "proof-material-example"},
    )
    assert uploaded.status_code == 201, uploaded.text
    check_error(issue(client, base, task, shown, "proof-material-fence"), 409, "conflict")
    deleted = client.delete(
        f"/api/research-tasks/{task}/materials/{uploaded.json()['material_id']}",
        headers={"Idempotency-Key": "proof-material-tombstone"},
    )
    assert deleted.status_code == 204, deleted.text
    check_error(issue(client, base, task, shown, "proof-material-fence"), 409, "conflict")
    assert revoke(client, base, task, created.json()["receipt_id"]).status_code == 200
    assert db_counts(client.app) == (1, 1, 0)


def test_receipt_rechecks_canonical_shared_document_authority(enabled_chat, monkeypatch):
    client, _, conversation, _ = enabled_chat
    base, task = paths(enabled_chat)
    source = create_library(client)
    document = upload(client, source["id"])
    # Set up a synthetic selected-library starting state; all subsequent
    # rendering, issuance and detachment run through their actual entry points.
    with client.app.state.database.session() as db:
        db.execute(update(AgentConversationRow).where(
            AgentConversationRow.conversation_id == str(conversation),
        ).values(reference_knowledge_base_id=source["id"]))
    shown = display(enabled_chat, monkeypatch, "shared-evidence")
    latest = projection._get(enabled_chat)[-1]
    citations = latest["assistant"]["citations"]
    assert any(c["source_kind"] == "shared_material" and c["material_id"] == document["id"]
               for c in citations)
    created = issue(client, base, task, shown, "proof-shared-authority")
    assert created.status_code == 201, created.text
    detached = mutation(
        client, "delete", f"/api/shared-knowledge-bases/{source['id']}/documents/{document['id']}"
    )
    assert detached.status_code in {200, 204}
    check_error(issue(client, base, task, shown, "proof-shared-authority"), 409, "conflict")
    assert revoke(client, base, task, created.json()["receipt_id"]).status_code == 200
    assert db_counts(client.app) == (1, 1, 0)


def test_generated_only_declares_new_receipt_operations(enabled_chat):
    app = enabled_chat[0].app
    specs = app.openapi()["paths"]
    base = "/api/agent/conversations/{conversation_id}/theory-plan-confirmation-receipts"
    assert set(specs[base]["post"]["responses"]) == {
        "200", "201", "401", "403", "404", "409", "415", "422",
    }
    assert set(specs[base + "/capability"]["get"]["responses"]) == {"200", "401", "404", "422"}
    assert set(specs[base + "/{receipt_id}/revoke"]["post"]["responses"]) == {
        "200", "401", "403", "404", "409", "415", "422",
    }
    assert set(specs[base + "/{receipt_id}/apply"]["post"]["responses"]) == {
        "200", "201", "401", "403", "404", "409", "415", "422",
    }


def test_enabled_ordinary_conversation_still_has_existing_legacy_model_contract(enabled_chat):
    # The old explicit human path is intentionally kept until separate C can
    # fence the formal save. New receipt operations never call that old path.
    legacy.test_chat_confirmation_saves_only_the_displayed_plan_in_a_later_user_turn(enabled_chat)
    assert db_counts(enabled_chat[0].app) == (0, 0, 1)
