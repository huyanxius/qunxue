# ruff: noqa: F811
import json
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import delete, text, update
from sqlalchemy.orm import Session
from test_durable_billing import wallet  # noqa: F401

from qunxue_api.adapters.model.metering import OperationScope, current_operation
from qunxue_api.adapters.research_agent.course_organization import (
    CourseKnowledgeGenerator,
    CourseOrganizationWorker,
)
from qunxue_api.adapters.sqlite.shared_knowledge import (
    SharedDocumentRow,
    SharedKnowledgeBaseRow,
    SharedKnowledgeDocumentRow,
)
from qunxue_api.modules.billing import BillingContextMissing


@pytest.mark.parametrize(
    "lose_lease",
    [
        False,
        True,
        "deleted",
        "detached",
        "checkpoint",
        "unconfigured",
    ],
)
def test_course_final_job_fence_prevents_charging_undelivered_job(wallet, lose_lease):
    runtime, engine = wallet
    # Only independent course tables; no catalog import or external model service.
    with engine.begin() as c:
        c.execute(text("CREATE TABLE users(user_id TEXT PRIMARY KEY)"))
    for table in [
        SharedKnowledgeBaseRow.__table__,
        SharedDocumentRow.__table__,
        SharedKnowledgeDocumentRow.__table__,
    ]:
        table.create(engine)

    @contextmanager
    def session():
        with Session(engine, expire_on_commit=False) as s:
            try:
                yield s
                s.commit()
            except BaseException:
                s.rollback()
                raise

    owner, document_id, kb_id = map(str, [uuid4(), uuid4(), uuid4()])
    now = datetime.now(UTC)
    with session() as s:
        s.execute(text("INSERT INTO users VALUES (:owner)"), {"owner": owner})
        s.add(
            SharedKnowledgeBaseRow(
                id=kb_id,
                owner_user_id=owner,
                request_key="synthetic",
                name="synthetic",
                description="",
                share_token=str(uuid4()),
                created_at=now,
                updated_at=now,
            )
        )
        s.add(
            SharedDocumentRow(
                id=document_id,
                owner_user_id=owner,
                request_key="synthetic",
                filename="synthetic.txt",
                media_type="text/plain",
                content_hash="synthetic",
                content=b"synthetic",
                size_bytes=9,
                parse_id=str(uuid4()),
                status="ready",
                segments=[{"segment_id": "s0", "text": "synthetic"}],
                knowledge={"summary": "original synthetic knowledge"},
                knowledge_checkpoints={"synthetic": "original checkpoint"},
                created_at=now,
            )
        )
        s.flush()
        s.add(SharedKnowledgeDocumentRow(knowledge_base_id=kb_id, document_id=document_id))

    class Database:
        pass

    db = Database()
    db.session = session
    generated = []
    invalidated = []

    def document_state():
        with engine.connect() as c:
            return c.execute(
                text(
                    "SELECT knowledge, knowledge_checkpoints, knowledge_status, knowledge_error, "
                    "job_token, job_started_at FROM shared_documents"
                )
            ).one()

    def invalidate():
        with session() as s:
            if lose_lease in (True, "checkpoint"):
                s.execute(
                    update(SharedDocumentRow)
                    .where(SharedDocumentRow.id == document_id)
                    .values(
                        job_token=str(uuid4()),
                        knowledge_status="running",
                        knowledge_error="synthetic current owner",
                        knowledge_checkpoints={"synthetic": "current checkpoint"},
                    )
                )
            elif lose_lease == "detached":
                s.execute(
                    delete(SharedKnowledgeDocumentRow).where(
                        SharedKnowledgeDocumentRow.document_id == document_id
                    )
                )
            elif lose_lease == "deleted":
                s.execute(update(SharedKnowledgeBaseRow).values(deleted_at=now))
        invalidated.append(document_state())

    class Billing:
        def open(self, **kwargs):
            if lose_lease == "unconfigured":
                raise BillingContextMissing("synthetic missing policy")
            assert kwargs["phase"] == "course_knowledge"
            return OperationScope(
                runtime, user_id="user", run_id=kwargs["run_id"], fingerprint="synthetic"
            )

    def generate(document):
        generated.append(document.id)
        scope = current_operation(required=True)
        attempt = scope.before_attempt_payload(
            {"model": "gpt-6-luna", "messages": [], "max_tokens": 100},
            provider_host="synthetic.test",
        )
        scope.complete(
            attempt,
            {
                "id": "course-synthetic",
                "model": "gpt-6-luna",
                "usage": {
                    "prompt_tokens": 1000,
                    "completion_tokens": 100,
                    "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                },
                "choices": [],
            },
            outcome="success",
        )
        if lose_lease:
            invalidate()
        return {
            "summary": "synthetic",
            "topics": [{"title": "synthetic", "summary": "synthetic", "segment_ids": ["s0"]}],
            "relations": [],
        }

    class CheckpointGenerator(CourseKnowledgeGenerator):
        def __init__(self):
            pass

        def __call__(self, document, *, checkpoints=None, on_checkpoint=None):
            generate(document)
            on_checkpoint({"synthetic": "stale result must not be saved"})
            pytest.fail("Lost checkpoint ownership must stop generation")

    worker = CourseOrganizationWorker(
        db,
        generate=CheckpointGenerator() if lose_lease == "checkpoint" else generate,
        billing=Billing(),
    )
    # True means a work item was handled, including safe abandonment, not delivery.
    assert worker.run_once() is True
    if invalidated:
        assert document_state() == invalidated[0]
    assert len(generated) == (0 if lose_lease == "unconfigured" else 1)
    if lose_lease != "unconfigured":
        with engine.connect() as c:
            run_id = c.scalar(text("SELECT run_id FROM billing_operations"))
        outcome = "error" if lose_lease else "success"
        # Repeated settlement cannot turn abandonment into a debit or charge twice.
        assert runtime.finish(run_id=run_id, outcome=outcome) == outcome
        # A late success after abandonment must not revive the settled operation.
        assert runtime.finish(run_id=run_id, outcome="success") == outcome
    with engine.connect() as c:
        assert c.scalar(text("SELECT balance FROM credit_accounts")) == (
            10000 if lose_lease else 9999
        )
        assert c.scalar(text("SELECT count(*) FROM credit_ledger")) == (0 if lose_lease else 1)
        if lose_lease == "unconfigured":
            assert c.scalar(text("SELECT count(*) FROM billing_operations")) == 0
            assert c.scalar(text("SELECT knowledge_status FROM shared_documents")) == "failed"
            assert c.scalar(text("SELECT job_token FROM shared_documents")) is None
            assert json.loads(c.scalar(text("SELECT knowledge FROM shared_documents"))) == {
                "summary": "original synthetic knowledge"
            }
            return
        assert c.scalar(text("SELECT status FROM billing_operations")) == (
            "error" if lose_lease else "success"
        )
        assert c.execute(
            text("SELECT hold_points, charged_points, credit_pico FROM billing_operations")
        ).one() == (0, 0 if lose_lease else 1, "0" if lose_lease else "1500000000000")
        assert c.scalar(text("SELECT billable FROM billing_attempts")) == (0 if lose_lease else 1)
        assert c.scalar(text("SELECT reference_cost_pico FROM billing_attempts")) == 150000000
        if not lose_lease:
            assert c.scalar(text("SELECT knowledge_status FROM shared_documents")) == "ready"
            assert c.scalar(text("SELECT job_token FROM shared_documents")) is None
            assert json.loads(c.scalar(text("SELECT knowledge FROM shared_documents"))) == {
                "summary": "synthetic",
                "topics": [{"title": "synthetic", "summary": "synthetic", "segment_ids": ["s0"]}],
                "relations": [],
            }
