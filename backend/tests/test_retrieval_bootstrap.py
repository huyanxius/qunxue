from types import MethodType

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from qunxue_api.adapters.theory_evidence import TheoryProfileRetriever
from qunxue_api.app_resources import (
    AppResources,
    ConfirmedAnalysisEvidenceReader,
    build_theory_evidence_source,
)
from qunxue_api.application import ResearchAnalysisApplication
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.knowledge_catalog import KnowledgeCatalog
from qunxue_api.modules.theory_matching import TheoryEvidenceSource


def test_bootstrap_injects_one_shared_retriever_into_m4_and_agent_tools(
    unstarted_client: TestClient,
    monkeypatch: MonkeyPatch,
) -> None:
    fixture_app = unstarted_client.app
    assert isinstance(fixture_app, FastAPI)
    retriever = fixture_app.state.knowledge_retriever
    evidence_retrievers: list[TheoryProfileRetriever | None] = []
    evidence_readers: list[ConfirmedAnalysisEvidenceReader] = []
    catalogs: list[KnowledgeCatalog] = []
    tool_retrievers: list[TheoryProfileRetriever | None] = []

    def capture_evidence_source(
        *,
        catalog: KnowledgeCatalog,
        retriever: TheoryProfileRetriever | None,
        read_confirmed_analysis: ConfirmedAnalysisEvidenceReader,
    ) -> TheoryEvidenceSource:
        catalogs.append(catalog)
        evidence_retrievers.append(retriever)
        evidence_readers.append(read_confirmed_analysis)
        return build_theory_evidence_source(
            catalog=catalog,
            retriever=retriever,
            read_confirmed_analysis=read_confirmed_analysis,
        )

    class CapturedToolRegistry:
        def __init__(self, *, retriever: TheoryProfileRetriever | None, **kwargs: object) -> None:
            del kwargs
            tool_retrievers.append(retriever)

    monkeypatch.setattr(
        "qunxue_api.bootstrap.ResearchDocumentToolRegistry",
        CapturedToolRegistry,
    )

    app = create_app(
        settings=fixture_app.state.settings,
        database=fixture_app.state.database,
        knowledge_retriever=retriever,
        app_resources=AppResources(theory_evidence_source_factory=capture_evidence_source),
    )

    with TestClient(app) as started:
        assert callable(started.app_state["schedule_research_material_ingestion"])
        with app.state.theory_matching_application_scope():
            pass
        with app.state.disciplinary_agent_scope() as application:
            application._tools_factory()

        assert app.state.knowledge_retriever is retriever
        assert evidence_retrievers == [retriever, retriever]
        assert catalogs == [app.state.knowledge_catalog, app.state.knowledge_catalog]
        assert tool_retrievers == [retriever]
        assert len(evidence_readers) == 2
        for reader in evidence_readers:
            assert isinstance(reader, MethodType)
            assert reader.__func__ is ResearchAnalysisApplication.confirmed_cycle_evidence
        assert isinstance(evidence_readers[0], MethodType)
        assert isinstance(evidence_readers[1], MethodType)
        assert evidence_readers[0].__self__ is not evidence_readers[1].__self__

        # Other local fixtures override retriever state after constructing the app.
        app.state.knowledge_retriever = None
        with app.state.theory_matching_application_scope():
            pass
        assert evidence_retrievers[-1] is None
