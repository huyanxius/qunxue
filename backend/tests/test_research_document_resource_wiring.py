"""The same nominal receipt and request owner serve every native document consumer."""

from dataclasses import FrozenInstanceError, fields
from uuid import UUID, uuid4

import pytest
from test_research_analysis_api import _authenticate

from qunxue_api.adapters.sqlite import research_document_mutation as sqlite
from qunxue_api.application import research_document_mutations as application
from qunxue_api.modules.research_framework import (
    ResearchDocumentMutationReceipt,
    ResearchDocumentMutationRepository,
)


def _check_request(documents):
    tasks = documents._research_tasks
    assert documents._formal_analysis_handoff.__self__._research_tasks is tasks
    assert documents._mutations._session is tasks._session
    assert documents._documents._repository._session is tasks._session
    assert documents._list_proposals_for_task.__self__._session is tasks._session
    return tasks


def test_document_resources_are_shared_only_within_their_request(unstarted_client):
    state = unstarted_client.app.state
    with state.research_document_application_scope() as editing:
        tasks = _check_request(editing)
    with state.research_project_exchange_application_scope() as exchange:
        export = exchange._list_documents_for_task.__self__
        assert _check_request(export) is exchange._research_tasks
        assert exchange._export_document_markdown.__self__ is export._documents
        assert export._mutations is not editing._mutations
    with state.research_document_proposal_application_scope() as approval:
        service = approval._proposals
        validation = service._validate_proposal.__self__
        assert _check_request(validation) is approval._research_tasks
        assert validation._mutations is approval._mutations
        assert validation._invalidate_method_plan is approval._invalidate_method_plan
        assert service._repository is validation._list_proposals_for_task.__self__
        assert service._documents is validation._documents
        assert approval._research_tasks is not tasks
    with state.disciplinary_agent_scope() as agent:
        tools = agent._tools_factory()
        documents = tools._documents
        assert _check_request(documents) is tools._workflow._task_repository
        assert documents._formal_analysis_handoff.__self__ is tools._analysis
        assert tools._proposals._validate_proposal.__self__ is documents
        assert tools._proposals._repository is documents._list_proposals_for_task.__self__
        assert documents._mutations is not approval._mutations


def test_completed_and_failed_receipts_round_trip_through_existing_imports(client):
    assert application.ResearchDocumentMutationReceipt is ResearchDocumentMutationReceipt
    assert sqlite.ResearchDocumentMutationReceipt is ResearchDocumentMutationReceipt
    assert application.ResearchDocumentMutationRepository is ResearchDocumentMutationRepository
    state = client.app.state
    owner = UUID(_authenticate(client))
    result_id = uuid4()

    def claim(repository: ResearchDocumentMutationRepository, key: str):
        return repository.claim(
            user_id=owner,
            idempotency_key=key,
            operation="synthetic-write",
            request_hash=application.mutation_request_hash({"version": 1}),
        )

    with state.research_document_application_scope() as documents:
        ledger = documents._mutations
        first = claim(ledger, "retry")
        failed = ledger.fail(request_id=first.request_id)
        assert type(failed) is ResearchDocumentMutationReceipt
        assert failed.status == "failed"
    with state.research_document_proposal_application_scope() as approval:
        retry = claim(approval._mutations, "retry")
        assert retry == first
        completed = approval._mutations.complete(
            request_id=retry.request_id, result_id=result_id, result_version=2
        )
        assert completed.status == "completed"
    with state.research_method_plan_application_scope() as methods:
        replay = claim(methods._mutations, "retry")
        assert replay == completed
        assert (replay.result_id, replay.result_version) == (result_id, 2)
        assert not hasattr(replay, "__dict__")
        for field in fields(replay):
            with pytest.raises(FrozenInstanceError):
                setattr(replay, field.name, None)
