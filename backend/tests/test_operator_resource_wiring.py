"""Operator-funded models must not be separated from their authorization at startup."""

from itertools import product
from threading import Event

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from pydantic_settings import SettingsConfigDict
from sqlalchemy import text

from qunxue_api.adapters.model.billing_operations import SqliteBillingOperations
from qunxue_api.adapters.research_agent import operator_resources
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import ModelFallbackSettings, Settings

PHASES = ("memory_overview", "memory_learning", "course_knowledge")


class _SyntheticSettings(Settings):
    model_config = SettingsConfigDict(env_file=None)


def _app(client, *, learning=True, sponsored=PHASES):
    return create_app(
        database=client.app.state.database,
        settings=_SyntheticSettings(
            database_url=client.app.state.settings.database_url,
            runtime_mode="base",
            model_name="test-model",
            model_base_url="https://primary.invalid/v1",
            model_api_key=SecretStr("synthetic"),
            model_extra_headers={"X-Route": SecretStr("primary")},
            model_fallbacks=[
                ModelFallbackSettings(
                    base_url="https://backup.invalid/v1",
                    api_key=SecretStr("synthetic"),
                    extra_headers={"X-Route": SecretStr("backup")},
                )
            ],
            billing_model_aliases={"test-model": "gpt-6-luna"},
            billing_phase_policies={phase: "operator" for phase in sponsored},
            memory_learning_enabled=learning,
            model_timeout_seconds=75,
        ),
    )


def test_operator_resource_matrix_keeps_the_authorizing_ledger(unstarted_client):
    state = _app(unstarted_client).state
    for policies in product(("operator", "user", None), repeat=3):
        grants = {k: v for k, v in zip(PHASES, policies, strict=True) if v is not None}
        ledger = SqliteBillingOperations(
            state.database, state.billing_operations.runtime, phase_policies=grants
        )
        for learning in (True, False):
            resources = operator_resources.build_operator_resources(
                endpoints=state.model_endpoints,
                route_executor=state.model_router,
                billing=ledger,
                memory_learning_enabled=learning,
                model_timeout_seconds=15,
            )
            bindings = (resources.overview, resources.learning, resources.course)
            for phase, (provider, billing) in zip(PHASES, bindings, strict=True):
                enabled = grants.get(phase) == "operator" and (
                    phase != "memory_learning" or learning
                )
                if enabled:
                    assert provider is not None and billing is ledger
                else:
                    assert provider is billing is None


def test_disabled_or_incomplete_wiring_skips_adapters(unstarted_client, monkeypatch):
    state = _app(unstarted_client).state
    ledger = state.billing_operations
    unmetered = SqliteBillingOperations(state.database, None, phase_policies=ledger.phase_policies)
    disabled = SqliteBillingOperations(state.database, ledger.runtime)

    def forbidden(*args, **kwargs):
        pytest.fail("disabled operator capability constructed a model adapter")

    for name in ("PydanticMemoryOverview", "PydanticMemoryExtractor", "CourseKnowledgeGenerator"):
        monkeypatch.setattr(operator_resources, name, forbidden)
    for endpoints, billing in (
        ((), ledger),
        (state.model_endpoints, unmetered),
        (state.model_endpoints, disabled),
    ):
        assert operator_resources.build_operator_resources(
            endpoints=endpoints,
            route_executor=state.model_router,
            billing=billing,
            memory_learning_enabled=True,
            model_timeout_seconds=20,
        ) == operator_resources.OperatorResources()


@pytest.mark.parametrize(
    "sponsored, learning", [(PHASES, True), (PHASES, False), (("memory_learning",), True)]
)
def test_operator_lifespan_keeps_primary_memory_and_routed_courses(
    unstarted_client, monkeypatch, sponsored, learning
):
    app = _app(unstarted_client, learning=learning, sponsored=sponsored)
    state = app.state
    overview = state.memory_overview
    worker = state.memory_worker
    course = state.course_organization_worker

    assert len(state.model_endpoints) == 2
    if "memory_overview" in sponsored:
        assert overview.generate._timeout == 45
        assert overview.generate._headers == {"X-Route": "primary"}
        assert overview.billing is state.billing_operations
    else:
        assert overview.generate is overview.billing is None
    if "course_knowledge" in sponsored:
        assert course.generate.router is state.model_router
        assert course.billing is state.billing_operations
    else:
        assert course.generate is course.billing is None
    if learning:
        assert worker._extractor._extra_headers == {"X-Route": "primary"}
        assert worker._extractor._timeout == 45
        assert worker._billing is state.billing_operations
    else:
        assert worker._extractor is worker._billing is None

    # Observe scheduling only; the existing assembly suite exercises all three
    # actual metered calls, exhaustion and mixed policies with MockTransport.
    learned, organized = Event(), Event()
    monkeypatch.setattr(worker, "run_once", learned.set)
    monkeypatch.setattr(course, "run_once", organized.set)
    with TestClient(app):
        assert organized.wait(5)
        if learning:
            assert learned.wait(5)
    assert learned.is_set() is learning
    with state.database.engine.connect() as conn:
        for table in ("billing_attempts", "billing_operations", "credit_ledger"):
            assert conn.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 0
