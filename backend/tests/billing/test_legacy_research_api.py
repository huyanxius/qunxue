# ruff: noqa: F811
import json
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.config import Config
from conftest import alembic_config  # noqa: F401
from fastapi.testclient import TestClient
from sqlalchemy import text
from test_account_management_api import account_test_client, client, register  # noqa: F401
from test_theory_matching_service import RELEASE, _bundle

from qunxue_api.adapters.model import ModelGateway
from qunxue_api.adapters.model.openai_compatible_provider import OpenAICompatibleModelProvider
from qunxue_api.adapters.sqlite.durable_billing import DurableBilling
from qunxue_api.adapters.theory_evidence import TheoryProfileRetriever
from qunxue_api.app_resources import AppResources, ConfirmedAnalysisEvidenceReader
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.billing import PriceBook
from qunxue_api.modules.knowledge_catalog import (
    KnowledgeCatalog,
    KnowledgeReleaseLevel,
    KnowledgeReleaseRef,
)
from qunxue_api.modules.research_intake import ConfirmedPhenomenonSnapshot
from qunxue_api.modules.theory_matching import EvidenceBundleSnapshot, TheoryEvidenceSource
from qunxue_api.settings import Settings


@pytest.mark.parametrize("mode", ["success", "insufficient", "persistence_failure"])
def test_extraction_route_charges_on_success_and_preserves_replay(client, monkeypatch, mode):
    database = client.app.state.database
    app = create_app(
        settings=Settings(
            _env_file=None,
            database_url=client.app.state.settings.database_url,
            runtime_mode="base",
            model_base_url="https://synthetic.test/v1",
            model_api_key="synthetic",
            model_name="gpt-6-luna",
            account_signing_key="synthetic",
        ),
        database=database,
        require_email_verification=False,
    )
    client = TestClient(app)
    identity = register(client, "synthetic-research@example.com")
    user_id = identity["user"]["user_id"]
    if mode == "insufficient":
        with database.engine.begin() as conn:
            conn.execute(
                text("UPDATE credit_accounts SET balance=0 WHERE user_id=:user"), {"user": user_id}
            )
    calls = []

    class Response:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, limit):
            output = {
                "status": "ok",
                "knowledge_release_id": None,
                "theory_ids": [],
                "output": {
                    "phenomenon": "Synthetic phenomenon",
                    "research_intent": None,
                    "context": None,
                    "source_ref_ids": [],
                },
            }
            return json.dumps(
                {
                    "id": "synthetic-extraction",
                    "model": "gpt-6-luna",
                    "choices": [
                        {"message": {"content": json.dumps(output)}, "finish_reason": "stop"}
                    ],
                    "usage": {
                        "prompt_tokens": 1000,
                        "completion_tokens": 100,
                        "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                    },
                }
            ).encode()

    def transport(request, **kwargs):
        calls.append(request)
        return Response()

    monkeypatch.setattr("qunxue_api.adapters.model.openai_compatible_provider.urlopen", transport)
    headers = {"Idempotency-Key": str(uuid4())}
    created = client.post(
        "/api/research-tasks", json={"entry_type": "direct_input"}, headers=headers
    )
    assert created.status_code == 201, created.text
    task_id = created.json()["task_id"]
    submitted = client.post(
        f"/api/research-tasks/{task_id}/inputs/direct",
        headers=headers,
        json={"phenomenon": "Synthetic input", "research_intent": None, "context": None},
    )
    assert submitted.status_code == 200
    if mode == "persistence_failure":

        def failed_save(self, **kwargs):
            raise RuntimeError("synthetic save failure")

        monkeypatch.setattr(
            "qunxue_api.modules.research_intake.PhenomenonService.save_candidate", failed_save
        )
    url = f"/api/research-tasks/{task_id}/phenomenon-candidates"
    args = dict(headers=headers, json={"expected_task_version": 1, "requested_count": 1})
    if mode == "persistence_failure":
        with pytest.raises(RuntimeError, match="synthetic save failure"):
            client.post(url, **args)
    else:
        result = client.post(url, **args)
        if mode == "insufficient":
            assert result.status_code == 402
            assert result.json()["error"]["code"] == "credits_depleted"
        else:
            assert result.status_code == 200, result.text
            assert result.json()["candidates"][0]["phenomenon"] == "Synthetic phenomenon"
            assert client.post(url, **args).json() == result.json()
    assert len(calls) == (0 if mode == "insufficient" else 1)
    with database.engine.connect() as c:
        assert c.scalar(text("SELECT balance FROM credit_accounts")) == {
            "insufficient": 0,
            "success": 999,
            "persistence_failure": 1000,
        }[mode]
        assert c.scalar(text("SELECT count(*) FROM credit_ledger WHERE kind='usage'")) == (
            1 if mode == "success" else 0
        )
        assert c.scalar(text("SELECT count(*) FROM billing_attempts")) == len(calls)


MATCHING_RELEASE = replace(RELEASE, level=KnowledgeReleaseLevel.FINAL)


class StaticMatchingEvidence:
    def __init__(self, bundle: EvidenceBundleSnapshot) -> None:
        self.bundle = bundle

    def retrieve(
        self,
        *,
        user_id: UUID | None = None,
        phenomenon: ConfirmedPhenomenonSnapshot,
        release: KnowledgeReleaseRef,
    ) -> EvidenceBundleSnapshot:
        assert user_id is not None
        assert release == self.bundle.release
        return self.bundle


def static_matching_evidence_factory(
    *,
    catalog: KnowledgeCatalog,
    retriever: TheoryProfileRetriever | None,
    read_confirmed_analysis: ConfirmedAnalysisEvidenceReader,
) -> TheoryEvidenceSource:
    return StaticMatchingEvidence(replace(_bundle(3), release=MATCHING_RELEASE))


@pytest.fixture
def matching_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    alembic_config: Config,
) -> Iterator[TestClient]:
    with account_test_client(
        tmp_path,
        monkeypatch,
        alembic_config,
        app_resources=AppResources(theory_evidence_source_factory=static_matching_evidence_factory),
    ) as test_client:
        yield test_client


@pytest.mark.parametrize("mode", ["success", "unknown_usage"])
def test_unbilled_matching_and_retry_routes_keep_sqlite_owner_and_error_contract(
    matching_client, monkeypatch, mode
):
    from types import SimpleNamespace

    from test_theory_matching_api import _create_confirmed_task, _start_payload

    client = matching_client
    navigation, phenomenon = _create_confirmed_task(client)
    assert client.get("/api/account/credits").status_code == 200
    database = client.app.state.database
    with database.engine.connect() as c:
        user_id = c.scalar(
            text("SELECT user_id FROM research_tasks WHERE task_id=:task"),
            {"task": navigation["task_id"]},
        )
        ledger_count = c.scalar(text("SELECT count(*) FROM credit_ledger"))
    client.app.state.billing_operations.runtime = DurableBilling(
        database.engine,
        price_book=PriceBook(credits_per_usd=10000, version="synthetic"),
        max_attempt_pico=10**11,
        max_operation_pico=10**11,
        daily_budget_pico=10**12,
    )
    provider = OpenAICompatibleModelProvider(
        base_url="https://synthetic.test/v1",
        api_key=None,
        model="gpt-6-luna",
        timeout_seconds=1,
        capability_tier="base",
        require_billing=False,
    )
    client.app.state.model_gateway = ModelGateway(
        provider=provider,
        recorder=client.app.state.model_invocation_recorder,
        contract_version="synthetic",
    )
    release = MATCHING_RELEASE
    client.app.state.knowledge_catalog = SimpleNamespace(current_release=lambda **kwargs: release)
    calls = []

    class Response:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, limit):
            output = {
                "verdict": "conditional",
                "match_rationale": "Synthetic evidence",
                "applicable_conditions": [],
                "limitations": [],
                "material_requirements": [],
                "evidence_gaps": [],
                "alternative_explanations": [],
                "evidence_ref_ids": [],
            }
            content = {
                "status": "ok",
                "knowledge_release_id": release.knowledge_release_id,
                "theory_ids": [],
                "output": {} if len(calls) == 2 else output,
            }
            body = {
                "id": f"synthetic-route-{len(calls)}",
                "model": "gpt-6-luna",
                "choices": [{"message": {"content": json.dumps(content)}, "finish_reason": "stop"}],
                "usage": {
                    "prompt_tokens": 1000,
                    "completion_tokens": 100,
                    "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                },
            }
            if mode == "unknown_usage" and len(calls) == 4:
                body.pop("usage")
            return json.dumps(body).encode()

    def transport(request, **kwargs):
        calls.append(request)
        return Response()

    monkeypatch.setattr("qunxue_api.adapters.model.openai_compatible_provider.urlopen", transport)
    headers = {"Idempotency-Key": str(uuid4())}
    url = f"/api/research-tasks/{navigation['task_id']}/match-runs"
    payload = _start_payload(
        navigation, phenomenon, knowledge_release_id=release.knowledge_release_id
    )
    result = client.post(url, headers=headers, json=payload)
    assert result.status_code == 200, result.text
    original = result.json()
    assert original["status"] == "partial_failure"
    assert original["completed_candidate_count"] == 2
    assert original["failed_candidate_count"] == 1 and len(calls) == 3
    assert client.post(url, headers=headers, json=payload).json() == original
    assert len(calls) == 3
    candidate = original["failed_candidates"][0]
    assert candidate["failure_code"] == "model_invalid_output"
    assert candidate["retryable"] is True
    retry_url = (
        f"/api/match-runs/{original['match_run_id']}/candidates/{candidate['candidate_id']}/retry"
    )
    retry_payload = {
        "expected_match_run_version": original["version"],
        "expected_candidate_version": candidate["version"],
    }
    retry_headers = {"Idempotency-Key": str(uuid4())}
    retry = client.post(retry_url, headers=retry_headers, json=retry_payload)
    # Missing usage is not a billing failure on the intentionally unbilled route.
    assert retry.status_code == 200, retry.text
    assert len(calls) == 4
    assert retry.json()["status"] == "awaiting_decision"
    assert retry.json()["failed_candidate_count"] == 0
    assert retry.json()["completed_candidate_count"] == 3
    assert (
        client.post(retry_url, headers=retry_headers, json=retry_payload).json() == retry.json()
    )
    assert len(calls) == 4
    assert client.get(f"/api/match-runs/{original['match_run_id']}").json() == retry.json()
    with database.engine.connect() as c:
        assert c.scalar(
            text("SELECT balance FROM credit_accounts WHERE user_id=:user"), {"user": user_id}
        ) == 1000
        assert c.scalar(text("SELECT count(*) FROM credit_ledger")) == ledger_count
        assert c.scalar(text("SELECT count(*) FROM billing_operations")) == 0
        assert c.scalar(text("SELECT count(*) FROM billing_attempts")) == 0
        assert c.scalar(text("SELECT count(*) FROM match_runs")) == 1
        assert c.scalar(text("SELECT count(*) FROM theory_matching_requests")) == 1
        assert c.scalar(text("SELECT user_id FROM theory_matching_requests")) == user_id
    register(client, "synthetic-matching-other@example.com")
    rejected = client.post(retry_url, headers=retry_headers, json=retry_payload)
    assert rejected.status_code == 404 and len(calls) == 4
