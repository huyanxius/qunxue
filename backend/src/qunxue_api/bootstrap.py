import asyncio
import logging
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager, nullcontext, suppress
from datetime import UTC, datetime, timedelta
from threading import Lock
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException as StarletteHTTPException

from qunxue_api.account_extension import install_account_management, provision_initial_administrator
from qunxue_api.adapters.email import ResendEmailProvider
from qunxue_api.adapters.frontier_embedding import (
    FrontierEmbeddingConfig,
    FrontierEmbeddingProvider,
    FrontierVectorIndex,
)
from qunxue_api.adapters.model import (
    BuiltInCaseCatalog,
    ModelEndpoint,
    ModelGateway,
    ModelInvocationError,
    ModelProvider,
    ModelRouteExecutor,
    OpenAICompatibleModelProvider,
    ProbeableModelProvider,
    RoutedModelProvider,
    SqliteModelAttemptRecorder,
    SqliteModelInvocationRecorder,
    create_deterministic_mock_provider,
)
from qunxue_api.adapters.model.billing_operations import SqliteBillingOperations
from qunxue_api.adapters.model.material_access import model_material_access_scope
from qunxue_api.adapters.model.product_billing import (
    ATTEMPT_USD_MICRO,
    DAILY_USD_MICRO,
    OPERATION_USD_MICRO,
    PICO_PER_MICRO,
    product_price_book,
)
from qunxue_api.adapters.research_agent import (
    DeterministicKnowledgeRunner,
    OpenAICompatibleEmbeddingProvider,
    OpenWebResearchClient,
    PydanticAIKnowledgeRunner,
    SiliconFlowRerankerProvider,
)
from qunxue_api.adapters.research_agent.course_organization import (
    CourseKnowledgeGenerator,
    CourseOrganizationWorker,
)
from qunxue_api.adapters.research_agent.memory_extractor import PydanticMemoryExtractor
from qunxue_api.adapters.research_agent.memory_overview import PydanticMemoryOverview
from qunxue_api.adapters.research_agent.memory_tools import AgentMemoryTools
from qunxue_api.adapters.research_agent.prompt_manifest import classroom_prompt_manifest
from qunxue_api.adapters.research_agent.shared_knowledge import SharedKnowledgeReferences
from qunxue_api.adapters.research_agent.theory_presentation_tools import (
    ResearchToolsWithTheoryPresentation as ResearchDocumentToolRegistry,
)
from qunxue_api.adapters.research_exchange import map_published_qunxue_project
from qunxue_api.adapters.research_materials import parse_material
from qunxue_api.adapters.research_materials.doi import CrossrefDoiMetadataResolver
from qunxue_api.adapters.retrieval import (
    RETRIEVAL_CORPUS_SCHEMA_VERSION,
    HybridRetriever,
    SqliteRetrievalIndex,
)
from qunxue_api.adapters.security import Argon2PasswordHasher
from qunxue_api.adapters.sqlite.account_management_repository import SqliteAccountRepository
from qunxue_api.adapters.sqlite.agent_memory_repository import SqliteMemoryRepository
from qunxue_api.adapters.sqlite.billing_repository import SqliteCreditRepository
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.durable_billing import DurableBilling
from qunxue_api.adapters.sqlite.frontier_repository import SqliteFrontierStore
from qunxue_api.adapters.sqlite.identity_repository import SqliteIdentityRepository
from qunxue_api.adapters.sqlite.knowledge_catalog import SqliteKnowledgeCatalog
from qunxue_api.adapters.sqlite.material_vector_cache import SqliteMaterialVectorCache
from qunxue_api.adapters.sqlite.memory_learning_repository import SqliteMemoryLearningRepository
from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.adapters.sqlite.research_cycle_repository import SqliteResearchCycleRepository
from qunxue_api.adapters.sqlite.research_document import (
    SqliteResearchDocumentRepository,
)
from qunxue_api.adapters.sqlite.research_document_mutation import (
    SqliteResearchDocumentMutationRepository,
)
from qunxue_api.adapters.sqlite.research_document_proposal import (
    SqliteResearchDocumentProposalRepository,
)
from qunxue_api.adapters.sqlite.research_material_repository import (
    SqliteResearchMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_material_search import (
    SqliteResearchMaterialSearchRepository,
)
from qunxue_api.adapters.sqlite.research_method_repository import SqliteMethodPlanRepository
from qunxue_api.adapters.sqlite.research_project_audit import (
    SqliteResearchProjectAuditRepository,
)
from qunxue_api.adapters.sqlite.research_task_repository import (
    SqliteResearchTaskRepository,
)
from qunxue_api.adapters.sqlite.shared_knowledge import SqliteSharedKnowledgeRepository
from qunxue_api.adapters.sqlite.teaching import SqliteTeachingRepository
from qunxue_api.adapters.sqlite.teaching_documents import TeachingDocuments
from qunxue_api.adapters.sqlite.theory_matching import (
    SqliteMatchingRequestRepository,
    SqliteMatchRunRepository,
)
from qunxue_api.adapters.sqlite.transcription_dispatch import SqliteTranscriptionDispatch
from qunxue_api.adapters.theory_evidence import (
    CatalogTheoryLexicalRetriever,
    TheoryModelContext,
    TheoryProfileRetriever,
)
from qunxue_api.adapters.transcription import (
    DashScopeTranscriptionProvider,
    OpenAICompatibleTranscriptionProvider,
    parse_imported_transcript,
)
from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.contracts.material_pagination import MATERIAL_CURSOR_HEADER
from qunxue_api.api.contracts.teaching import TeachingResult
from qunxue_api.api.csrf import RequestOriginMiddleware
from qunxue_api.api.private_cache import PrivateResponseCacheMiddleware
from qunxue_api.api.request_id import REQUEST_ID_HEADER, RequestIdMiddleware, request_id_for
from qunxue_api.api.routes.agent import CONVERSATION_CORRELATED_OPERATIONS
from qunxue_api.api.routes.agent import router as agent_router
from qunxue_api.api.routes.frameworks import router as frameworks_router
from qunxue_api.api.routes.frontier import router as frontier_router
from qunxue_api.api.routes.health import router as health_router
from qunxue_api.api.routes.knowledge import router as knowledge_router
from qunxue_api.api.routes.matching import router as matching_router
from qunxue_api.api.routes.memories import MemoryValidationError
from qunxue_api.api.routes.memories import router as memories_router
from qunxue_api.api.routes.phenomena import example_router as phenomenon_examples_router
from qunxue_api.api.routes.phenomena import material_router as material_intakes_router
from qunxue_api.api.routes.phenomena import router as phenomena_router
from qunxue_api.api.routes.professional_materials import (
    router as professional_materials_router,
)
from qunxue_api.api.routes.research_analysis import router as research_analysis_router
from qunxue_api.api.routes.research_batch_coding import router as research_batch_coding_router
from qunxue_api.api.routes.research_cycle import router as research_cycle_router
from qunxue_api.api.routes.research_documents import router as research_documents_router
from qunxue_api.api.routes.research_exchange import router as research_exchange_router
from qunxue_api.api.routes.research_materials import router as research_materials_router
from qunxue_api.api.routes.research_method import router as research_method_router
from qunxue_api.api.routes.research_tasks import router as research_tasks_router
from qunxue_api.api.routes.session import router as session_router
from qunxue_api.api.routes.shared_knowledge import router as shared_knowledge_router
from qunxue_api.api.routes.teaching import router as teaching_router
from qunxue_api.api.routes.transcription import router as transcription_router
from qunxue_api.app_resources import (
    AppResources,
    ResearchBatchCodingResources,
    ResearchIntakeResources,
    bind_theory_model_context,
    build_research_document_wiring,
    build_theory_evidence_source,
    build_theory_matching_wiring,
)
from qunxue_api.application import (
    DisciplinaryAgentApplication,
    ProfessionalMaterialsApplication,
    ResearchAnalysisApplication,
    ResearchBatchCodingApplication,
    ResearchCycleApplication,
    ResearchDocumentApplication,
    ResearchDocumentProposalApplication,
    ResearchJourney,
    ResearchJourneyDependencies,
    ResearchMaterialApplication,
    ResearchMethodPlanApplication,
    ResearchProjectExchangeApplication,
    ResearchStartApplication,
    TheoryMatchingApplication,
    TranscriptionApplication,
)
from qunxue_api.application.agent_research_workflow import AgentResearchWorkflow
from qunxue_api.application.frontier_knowledge_links import FrontierKnowledgeLinks
from qunxue_api.application.frontier_reading_priority import FrontierReadingPriority
from qunxue_api.application.memory_learning import MemoryLearningWorker
from qunxue_api.application.memory_overview import MemoryOverview
from qunxue_api.application.shared_knowledge import SharedKnowledgeApplication
from qunxue_api.application.teaching_assistant import TeachingAssistantApplication
from qunxue_api.application.teaching_execution import ClassroomPromptRecipe, TeachingExecution
from qunxue_api.modules.account_management import AccountManagementService
from qunxue_api.modules.agent_conversation import (
    AgentPromptManifest,
    ConversationNotFound,
    ConversationService,
)
from qunxue_api.modules.agent_memory import MemoryService
from qunxue_api.modules.billing import SIGNUP_GRANT, BillingOperations
from qunxue_api.modules.frontier_knowledge import FrontierService
from qunxue_api.modules.identity import (
    EmailAlreadyRegistered,
    EmailDeliveryUnavailable,
    IdentityError,
    IdentityService,
    InvalidEmail,
    InvalidVerificationCode,
    Unauthenticated,
    VerificationCodeRateLimited,
)
from qunxue_api.modules.knowledge_catalog import KnowledgeCatalog
from qunxue_api.modules.research_analysis import ResearchAnalysisService
from qunxue_api.modules.research_framework import (
    ResearchDocumentProposalService,
    ResearchDocumentService,
)
from qunxue_api.modules.research_intake import (
    PhenomenonService,
    ResearchStartIdempotencyConflict,
    ResearchStartProposalConflict,
    ResearchStartProposalNotFound,
    ResearchStartSourceIncomplete,
    ResearchTaskNotFound,
    ResearchTaskService,
)
from qunxue_api.modules.research_materials import MaterialParseError
from qunxue_api.modules.research_method import MethodPlanService
from qunxue_api.modules.shared_knowledge import (
    SharedKnowledgeForbidden,
    SharedKnowledgeUnavailable,
    SharedKnowledgeValidationError,
)
from qunxue_api.modules.teaching_assistant import TeachingError, require
from qunxue_api.modules.theory_matching import TheoryEvidenceSource
from qunxue_api.modules.transcription import (
    ProcessingLocation,
    TranscriptionProvider,
    UnavailableTranscriptionProvider,
)
from qunxue_api.settings import (
    KNOWLEDGE_ROOT,
    Settings,
    get_settings,
)

logger = logging.getLogger(__name__)
# Longer than the Agent worker lease. On restart these holds belong to abandoned
# runs and no surviving worker should settle them.
BILLING_HOLD_RECOVERY_AGE = timedelta(minutes=30)


def _build_transcription_provider(settings: Settings) -> TranscriptionProvider:
    if not settings.has_transcription_provider:
        return UnavailableTranscriptionProvider()
    provider_type = (
        DashScopeTranscriptionProvider
        if "dashscope" in (settings.transcription_base_url or "")
        and (settings.transcription_model or "").endswith("filetrans")
        else OpenAICompatibleTranscriptionProvider
    )
    return provider_type(
        base_url=settings.transcription_base_url or "",
        api_key=(
            settings.transcription_api_key.get_secret_value()
            if settings.transcription_api_key
            else ""
        ),
        model=settings.transcription_model or "",
        processing_location=ProcessingLocation(settings.transcription_processing_location),
        timeout_seconds=settings.transcription_timeout_seconds,
    )


def _build_research_document_proposal_service(
    *,
    session: Session,
    repository: SqliteResearchDocumentProposalRepository,
    documents: ResearchDocumentService,
    document_application: ResearchDocumentApplication,
) -> ResearchDocumentProposalService:
    """Bind validation and a savepoint to the caller's request session."""

    @contextmanager
    def request_savepoint() -> Iterator[None]:
        with session.begin_nested():
            yield

    return ResearchDocumentProposalService(
        repository=repository,
        documents=documents,
        atomic=request_savepoint,
        validate_proposal=document_application.validate_proposal,
    )


def create_app(
    *,
    settings: Settings | None = None,
    database: Database | None = None,
    journey_dependencies: ResearchJourneyDependencies | None = None,
    model_provider: ModelProvider | None = None,
    model_probe_transport: httpx.AsyncBaseTransport | None = None,
    knowledge_retriever: HybridRetriever | None = None,
    require_email_verification: bool = True,
    app_resources: AppResources | None = None,
) -> FastAPI:
    resolved_settings = settings or get_settings()
    resolved_database = database or Database(resolved_settings.database_url)
    resources = (
        app_resources if app_resources is not None
        else AppResources(theory_evidence_source_factory=build_theory_evidence_source)
    )

    transcription_dispatch = None
    if resolved_settings.transcription_execution == "worker":
        if resources.transcription_job_provider is None:
            raise ValueError("worker transcription requires a checkpointed provider")
        transcription_dispatch = SqliteTranscriptionDispatch(
            resolved_database,
            provider=resources.transcription_job_provider,
            wait_seconds=resolved_settings.transcription_timeout_seconds,
        )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if billing_runtime is not None:
            now = datetime.now(UTC)
            for endpoint in model_endpoints:
                billing_runtime.book.require_tariff(endpoint.model, now)
            billing_runtime.check_ledger()
            await asyncio.to_thread(
                billing_runtime.recover_stale,
                before=now - BILLING_HOLD_RECOVERY_AGE,
            )
        async with (
            (transcription_dispatch.lifespan()
             if transcription_dispatch is not None else nullcontext()),
            research_material_ingestion_lifespan() as schedule_ingestion,
            background_task_lifespan(app),
        ):
            yield {"schedule_research_material_ingestion": schedule_ingestion}

    @asynccontextmanager
    async def background_task_lifespan(app: FastAPI):
        probe_task = None
        memory_task = None
        course_task = None
        export_task = None

        async def clean_exports():
            while True:
                work = asyncio.create_task(asyncio.to_thread(clean_expired_exports))
                try:
                    count = await asyncio.shield(work)
                except asyncio.CancelledError:
                    # Drain the one bounded transaction before disposing DB state.
                    with suppress(Exception):
                        await work
                    raise
                except Exception:
                    logger.warning("Expired personal export cleanup failed; will retry.")
                    count = 0
                await asyncio.sleep(0.1 if count == 100 else 60)

        # Also runs in mock mode: retention must not depend on model credentials.
        export_task = asyncio.create_task(clean_exports(), name="qunxue-export-retention")
        if resolved_settings.runtime_mode != "mock":

            async def organize_courses():
                while True:
                    try:
                        worked = await asyncio.to_thread(
                            app.state.course_organization_worker.run_once
                        )
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.warning("Course processing will retry later.")
                        worked = False
                    await asyncio.sleep(0.1 if worked else 3)

            course_task = asyncio.create_task(organize_courses(), name="qunxue-course-processing")
        if memory_extractor is not None:

            async def learn_memories():
                while True:
                    try:
                        await asyncio.to_thread(app.state.memory_worker.run_once)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.warning("Memory learning scheduler will retry later.")
                    await asyncio.sleep(60)

            memory_task = asyncio.create_task(learn_memories(), name="qunxue-memory-learning")
        app.state.model_probe_task = probe_task
        try:
            yield
        finally:
            if export_task is not None:
                export_task.cancel()
                with suppress(asyncio.CancelledError):
                    await export_task
            if course_task is not None:
                course_task.cancel()
                with suppress(asyncio.CancelledError):
                    await course_task
            if memory_task is not None:
                memory_task.cancel()
                with suppress(asyncio.CancelledError):
                    await memory_task
            if probe_task is not None:
                probe_task.cancel()
                with suppress(asyncio.CancelledError):
                    await probe_task

    def clean_expired_exports() -> int:
        with resolved_database.session() as session:
            return SqliteAccountRepository(session).delete_expired_exports(now=datetime.now(UTC))

    def build_catalog_evidence_source(
        *,
        analysis_application: ResearchAnalysisApplication,
    ) -> TheoryEvidenceSource:
        # Resolve the shared app state at scope creation, preserving test overrides.
        catalog: KnowledgeCatalog = app.state.knowledge_catalog
        retriever: TheoryProfileRetriever | None = app.state.knowledge_retriever
        return resources.theory_evidence_source_factory(
            catalog=catalog,
            retriever=retriever,
            read_confirmed_analysis=analysis_application.confirmed_cycle_evidence,
        )

    app = FastAPI(
        title=resolved_settings.app_name,
        version="0.1.0",
        description="群学致知前后端架构基线 API。",
        lifespan=lifespan,
    )
    from qunxue_api.api.billing_errors import install_billing_error_handlers

    install_billing_error_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(resolved_settings.cors_allowed_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Accept", "Content-Type", "Idempotency-Key"],
        expose_headers=[REQUEST_ID_HEADER, "Retry-After", MATERIAL_CURSOR_HEADER],
    )
    app.add_middleware(RequestOriginMiddleware, allowed_origins=[
        *resolved_settings.cors_allowed_origins, *resolved_settings.request_allowed_origins,
    ])
    app.add_middleware(RequestIdMiddleware)
    app.add_middleware(PrivateResponseCacheMiddleware)
    app.state.settings = resolved_settings
    app.state.require_email_verification = require_email_verification
    app.state.email_provider = (
        ResendEmailProvider(
            api_key=resolved_settings.resend_api_key.get_secret_value(),
            from_email=resolved_settings.email_from,
        )
        if resolved_settings.has_resend_api_key
        else None
    )
    app.state.research_start_lock = Lock()
    app.state.database = resolved_database
    app.state.frontier_store = SqliteFrontierStore(resolved_database)
    app.state.frontier_vector_index = _create_frontier_vector_index(
        resolved_settings, app.state.frontier_store
    )
    # Public browse/search remains cost-free even after an administrator enables
    # embeddings. Only the authenticated research Agent may embed a query.
    app.state.frontier_service = FrontierService(app.state.frontier_store)
    app.state.frontier_agent_service = FrontierService(
        app.state.frontier_store, app.state.frontier_vector_index
    )
    app.state.knowledge_catalog = SqliteKnowledgeCatalog(
        resolved_database,
        knowledge_root=KNOWLEDGE_ROOT,
    )
    app.state.frontier_knowledge_links = FrontierKnowledgeLinks(
        app.state.frontier_store, app.state.knowledge_catalog, app.state.frontier_service
    )
    app.state.frontier_reading_priority = FrontierReadingPriority(
        app.state.frontier_store, app.state.frontier_service
    )
    resolved_knowledge_retriever = knowledge_retriever or _retriever_from_settings(
        resolved_settings
    )
    if resolved_knowledge_retriever is None and resolved_settings.has_model_api_key:
        resolved_knowledge_retriever = CatalogTheoryLexicalRetriever(app.state.knowledge_catalog)
    app.state.knowledge_retriever = resolved_knowledge_retriever
    builtin_case_catalog = BuiltInCaseCatalog.default()
    model_endpoints = (
        _model_endpoints_from_settings(resolved_settings)
        if _effective_model_runtime_mode(resolved_settings) != "mock"
        else ()
    )
    if model_provider is None:
        (
            resolved_model_provider,
            model_router,
            model_attempt_recorder,
        ) = _model_provider_from_settings(
            settings=resolved_settings,
            builtin_case_catalog=builtin_case_catalog,
            database=resolved_database,
            endpoints=model_endpoints,
            probe_transport=model_probe_transport,
        )
    else:
        resolved_model_provider = model_provider
        model_router = None
        model_attempt_recorder = None
    model_invocation_recorder = SqliteModelInvocationRecorder(resolved_database)
    app.state.builtin_case_catalog = builtin_case_catalog
    app.state.model_invocation_recorder = model_invocation_recorder
    app.state.model_endpoints = model_endpoints
    app.state.model_router = model_router
    app.state.model_attempt_recorder = model_attempt_recorder
    billing_runtime = (
        _billing_runtime(resolved_settings, resolved_database, model_endpoints)
        if model_endpoints else None
    )
    # Classroom activities are sponsored. Normal conversations always use the wallet.
    phase_policies = {**resolved_settings.billing_phase_policies, "teaching": "operator"}
    app.state.billing_operations = SqliteBillingOperations(
        resolved_database,
        billing_runtime,
        exempt_user_ids=lambda: getattr(app.state, "credit_exempt_user_ids", ()),
        phase_policies=phase_policies,
    )
    app.state.model_provider = resolved_model_provider
    app.state.model_gateway = ModelGateway(
        provider=resolved_model_provider,
        recorder=model_invocation_recorder,
        contract_version=resolved_settings.contract_version,
    )
    app.state.research_journey = (
        ResearchJourney(journey_dependencies) if journey_dependencies is not None else None
    )
    password_hasher = Argon2PasswordHasher()
    invalid_password_hash = password_hasher.hash("invalid-account-password")

    def reserve_session_request(*, scope: str, email: str, client_key: str) -> bool:
        # Commit attempts separately: failed authentication must not roll back its gate.
        with resolved_database.session() as session:
            return AccountManagementService(
                SqliteAccountRepository(session), password_hasher,
            ).reserve_public_request(scope=scope, email=email, client_key=client_key)

    @contextmanager
    def identity_service_scope() -> Iterator[IdentityService]:
        with resolved_database.session() as session:
            yield IdentityService(
                SqliteIdentityRepository(
                    session,
                    on_user_created=lambda user: (
                        SqliteCreditRepository(session).ensure_welcome_grant(
                            user_id=user.user_id, points=SIGNUP_GRANT, now=user.created_at,
                        )
                    ),
                ),
                password_hasher,
                invalid_password_hash=invalid_password_hash,
                session_ttl=timedelta(seconds=resolved_settings.session_ttl_seconds),
                email_provider=app.state.email_provider,
                require_email_verification=app.state.require_email_verification,
            )

    @contextmanager
    def research_task_service_scope() -> Iterator[ResearchTaskService]:
        with resolved_database.session() as session:
            yield ResearchIntakeResources(session).tasks

    @contextmanager
    def phenomenon_service_scope() -> Iterator[PhenomenonService]:
        with resolved_database.session() as session:
            yield ResearchIntakeResources(session).phenomena

    @contextmanager
    def phenomenon_extraction_scope(
        *, user_id: UUID, run_id: UUID, payload: object
    ) -> Iterator[PhenomenonService]:
        with resolved_database.session() as session:
            service = ResearchIntakeResources(session).phenomena
            if billing_runtime is None:
                yield service
                return
            billing = app.state.billing_operations.bound_to(session)
            with billing.open(
                user_id=user_id, run_id=run_id, payload=payload, phase="user_research"
            ) as operation:
                try:
                    yield service
                    operation.finish("success")
                    session.commit()
                except BaseException:
                    session.rollback()
                    raise

    def build_research_analysis_application(
        session,
        *,
        task_repository: SqliteResearchTaskRepository | None = None,
    ) -> ResearchAnalysisApplication:
        return ResearchAnalysisApplication(
            analysis=ResearchAnalysisService(SqliteResearchAnalysisRepository(session)),
            materials=SqliteResearchMaterialRepository(session),
            research_tasks=task_repository or SqliteResearchTaskRepository(session),
            commit=session.commit,
        )

    def assemble_theory_matching_application(
        *,
        analysis_application: ResearchAnalysisApplication,
        model_context: TheoryModelContext,
        match_runs: SqliteMatchRunRepository,
        matching_requests: SqliteMatchingRequestRepository,
        task_repository: SqliteResearchTaskRepository,
        method_plan_service: MethodPlanService,
        rollback: Callable[[], None] | None,
        billing: BillingOperations | None,
        commit: Callable[[], None] | None,
    ) -> TheoryMatchingApplication:
        return TheoryMatchingApplication(
            **build_theory_matching_wiring(
                catalog=app.state.knowledge_catalog,
                model_gateway=app.state.model_gateway,
                evidence_source=build_catalog_evidence_source(
                    analysis_application=analysis_application,
                ),
                model_context=model_context,
                match_runs=match_runs,
                matching_requests=matching_requests,
                task_repository=task_repository,
                method_plan_service=method_plan_service,
                contract_version=resolved_settings.contract_version,
                material_access_scope=model_material_access_scope,
            ),
            rollback=rollback,
            billing=billing,
            commit=commit,
        )

    def build_request_theory_matching_application(
        session: Session,
        *,
        rollback: Callable[[], None] | None,
        billing: BillingOperations | None,
        commit: Callable[[], None] | None,
    ) -> tuple[TheoryMatchingApplication, TheoryModelContext]:
        task_repository = SqliteResearchTaskRepository(session)
        analysis_application = build_research_analysis_application(
            session, task_repository=task_repository
        )
        model_context = bind_theory_model_context(
            has_owned_materials=SqliteResearchMaterialRepository(session).has_owned_materials,
            read_confirmed_analysis=analysis_application.confirmed_cycle_evidence,
        )
        application = assemble_theory_matching_application(
            analysis_application=analysis_application,
            model_context=model_context,
            match_runs=SqliteMatchRunRepository(session),
            matching_requests=SqliteMatchingRequestRepository(session),
            task_repository=task_repository,
            method_plan_service=MethodPlanService(SqliteMethodPlanRepository(session)),
            rollback=rollback,
            billing=billing,
            commit=commit,
        )
        return application, model_context

    @contextmanager
    def theory_matching_application_scope() -> Iterator[TheoryMatchingApplication]:
        # Task version CAS rejects competing writers without serializing model I/O or reads.
        with resolved_database.session() as session:
            application, _model_context = build_request_theory_matching_application(
                session,
                rollback=session.rollback,
                billing=app.state.billing_operations.bound_to(session) if billing_runtime else None,
                commit=session.commit,
            )
            yield application

    app.state.research_task_service_scope = research_task_service_scope
    app.state.phenomenon_service_scope = phenomenon_service_scope
    app.state.phenomenon_extraction_scope = phenomenon_extraction_scope
    app.state.theory_matching_application_scope = theory_matching_application_scope

    @contextmanager
    def research_material_application_scope() -> Iterator[ResearchMaterialApplication]:
        with resolved_database.session() as session:
            yield ResearchMaterialApplication(
                materials=SqliteResearchMaterialRepository(session),
                research_tasks=SqliteResearchTaskRepository(session),
                parser=parse_material,
                search=SqliteResearchMaterialSearchRepository(session),
                transcription_available=(
                    transcription_dispatch.available if transcription_dispatch is not None
                    else resolved_settings.transcription_execution == "legacy"
                    and resolved_settings.has_transcription_provider
                ),
                commit=session.commit,
                rollback=session.rollback,
            )

    app.state.research_material_application_scope = research_material_application_scope

    def process_research_material_ingestion(job_id: UUID) -> None:
        try:
            with research_material_application_scope() as application:
                application.process_ingestion(job_id)
        except MaterialParseError:
            logger.info(
                "research material ingestion needs user action",
                extra={"job_id": str(job_id)},
            )
        except Exception:
            logger.exception(
                "research material ingestion attempt failed",
                extra={"job_id": str(job_id)},
            )

    @asynccontextmanager
    async def research_material_ingestion_lifespan():
        max_workers = 2
        executor = ThreadPoolExecutor(
            max_workers=max_workers,
            thread_name_prefix="qunxue-material-ingestion",
        )
        loop = asyncio.get_running_loop()
        in_flight: set[UUID] = set()

        def schedule_research_material_ingestion(job_id: UUID) -> None:
            # SQLite holds work that cannot start in this lifespan yet.
            if job_id in in_flight or len(in_flight) >= max_workers:
                return
            future = executor.submit(process_research_material_ingestion, job_id)
            in_flight.add(job_id)
            future.add_done_callback(
                lambda _future: loop.call_soon_threadsafe(in_flight.discard, job_id)
            )

        def recoverable_ingestions() -> tuple[UUID, ...]:
            with research_material_application_scope() as application:
                return application.recoverable_ingestion_ids(limit=max_workers)

        async def schedule_recoverable_ingestions() -> None:
            if len(in_flight) >= max_workers:
                return
            for job_id in await asyncio.to_thread(recoverable_ingestions):
                schedule_research_material_ingestion(job_id)

        async def poll_ingestions() -> None:
            while True:
                await asyncio.sleep(1)
                try:
                    await schedule_recoverable_ingestions()
                except SQLAlchemyError:
                    logger.exception("research material ingestion scan failed")

        try:
            await schedule_recoverable_ingestions()
            poll_task = asyncio.create_task(poll_ingestions(), name="qunxue-material-ingestion")
            try:
                yield schedule_research_material_ingestion
            finally:
                poll_task.cancel()
                with suppress(asyncio.CancelledError):
                    await poll_task
        finally:
            # Drain the attempts already submitted. SQLite retains retries for the next lifespan.
            await asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=False)

    @contextmanager
    def professional_materials_application_scope() -> Iterator[ProfessionalMaterialsApplication]:
        with resolved_database.session() as session:
            yield ProfessionalMaterialsApplication(
                archive=SqliteProfessionalMaterialRepository(session),
                materials=SqliteResearchMaterialRepository(session),
                research_tasks=SqliteResearchTaskRepository(session),
                commit=session.commit,
                doi_resolver=CrossrefDoiMetadataResolver(),
            )

    app.state.professional_materials_application_scope = professional_materials_application_scope

    @contextmanager
    def shared_knowledge_scope():
        with resolved_database.session() as session:
            yield SharedKnowledgeApplication(
                SqliteSharedKnowledgeRepository(session), parser=parse_material
            )

    app.state.shared_knowledge_scope = shared_knowledge_scope

    @contextmanager
    def teaching_scope():
        with resolved_database.session() as session:
            materials = SqliteResearchMaterialRepository(session)

            def read_sources(owner, ids, parse_ids):
                items = []
                for material_id in ids:
                    material = materials.get_owned(UUID(material_id), user_id=owner)
                    require(material is not None, "提交材料不存在或已删除。", 404)
                    require(material.current_parse_id is not None, "所选材料尚未解析完成。", 409)
                    require(
                        materials.is_external_model_processable(
                            material.material_id, user_id=owner, task_id=material.task_id
                        ),
                        "此资料未授权用于模型分析。",
                        403,
                    )
                    parse_id = (
                        UUID(parse_ids[material_id])
                        if material_id in parse_ids
                        else material.current_parse_id
                    )
                    parsed = materials.get_parse(
                        material.material_id,
                        parse_id,
                        user_id=owner,
                        task_id=material.task_id,
                    )
                    require(parsed is not None, "材料解析版本不可用。", 409)
                    items.append(
                        {
                            "material_id": str(material.material_id),
                            "document_id": None,
                            "title": material.original_filename,
                            "parse_id": str(parse_id),
                            "segments": [
                                {"segment_id": b.segment_id, "text": b.text} for b in parsed.blocks
                            ],
                        }
                    )
                return items

            yield TeachingAssistantApplication(
                SqliteTeachingRepository(session),
                SharedKnowledgeApplication(
                    SqliteSharedKnowledgeRepository(session), parser=parse_material
                ),
                read_sources,
                TeachingDocuments(session),
            )

    app.state.teaching_scope = teaching_scope

    @app.exception_handler(TeachingError)
    async def teaching_error_handler(request, error):
        if error.status == status.HTTP_409_CONFLICT:
            body = ErrorResponse(
                error=ErrorDetail(
                    code="VALIDATION_ERROR",
                    message=str(error),
                    trace_id=request_id_for(request),
                )
            )
            return JSONResponse(status_code=error.status, content=body.model_dump(mode="json"))
        return JSONResponse(
            status_code=error.status,
            content={"error": {"code": "VALIDATION_ERROR", "message": str(error)}},
        )

    app.state.transcription_dispatch = transcription_dispatch
    transcription_provider = (
        _build_transcription_provider(resolved_settings)
        if resolved_settings.transcription_execution == "legacy"
        else UnavailableTranscriptionProvider()
    )

    @contextmanager
    def transcription_application_scope() -> Iterator[TranscriptionApplication]:
        with resolved_database.session() as session:
            yield TranscriptionApplication(
                materials=SqliteResearchMaterialRepository(session),
                archive=SqliteProfessionalMaterialRepository(session),
                research_tasks=SqliteResearchTaskRepository(session),
                provider=transcription_provider,
                jobs=transcription_dispatch,
                importer=parse_imported_transcript,
                commit=session.commit,
            )

    app.state.transcription_application_scope = transcription_application_scope

    @contextmanager
    def research_analysis_application_scope(
        *,
        serialize_writes: bool = False,
    ) -> Iterator[ResearchAnalysisApplication]:
        with resolved_database.session(immediate=serialize_writes) as session:
            yield build_research_analysis_application(session)

    app.state.research_analysis_application_scope = research_analysis_application_scope

    @contextmanager
    def research_batch_coding_application_scope() -> Iterator[ResearchBatchCodingApplication]:
        with resolved_database.session() as session:
            resources = ResearchBatchCodingResources(session)
            yield ResearchBatchCodingApplication(
                analysis=resources.analysis,
                materials=resources.materials,
                research_tasks=resources.research_tasks,
                batches=resources.batches,
            )

    app.state.research_batch_coding_application_scope = research_batch_coding_application_scope

    @contextmanager
    def research_project_exchange_application_scope() -> Iterator[
        ResearchProjectExchangeApplication
    ]:
        with resolved_database.session() as session:
            documents = ResearchDocumentService(
                repository=SqliteResearchDocumentRepository(session)
            )
            document_application = build_research_document_application(session, documents=documents)
            yield ResearchProjectExchangeApplication(
                research_tasks=SqliteResearchTaskRepository(session),
                materials=SqliteResearchMaterialRepository(session),
                professional_archive=SqliteProfessionalMaterialRepository(session),
                analysis=SqliteResearchAnalysisRepository(session),
                list_documents_for_task=document_application.list_for_task,
                export_document_markdown=documents.export_markdown,
                cycles=SqliteResearchCycleRepository(session),
                audit=SqliteResearchProjectAuditRepository(session),
                project_mapper=map_published_qunxue_project,
                commit=session.commit,
            )

    app.state.research_project_exchange_application_scope = (
        research_project_exchange_application_scope
    )

    def build_research_cycle_application(
        session: Session,
        *,
        task_repository: SqliteResearchTaskRepository,
        material_repository: SqliteResearchMaterialRepository,
        matches: SqliteMatchRunRepository,
    ) -> ResearchCycleApplication:
        return ResearchCycleApplication(
            analysis=build_research_analysis_application(
                session, task_repository=task_repository
            ),
            materials=material_repository,
            archive_basis=SqliteProfessionalMaterialRepository(session),
            research_tasks=task_repository,
            get_theory_plan_for_task=matches.get_confirmed_plan_for_task,
            snapshots=SqliteResearchCycleRepository(session),
        )

    @contextmanager
    def research_method_plan_application_scope() -> Iterator[ResearchMethodPlanApplication]:
        with resolved_database.session() as session:
            documents = SqliteResearchDocumentRepository(session)
            matches = SqliteMatchRunRepository(session)
            task_repository = SqliteResearchTaskRepository(session)
            cycle_application = build_research_cycle_application(
                session,
                task_repository=task_repository,
                material_repository=SqliteResearchMaterialRepository(session),
                matches=matches,
            )
            yield ResearchMethodPlanApplication(
                plans=MethodPlanService(SqliteMethodPlanRepository(session)),
                research_tasks=task_repository,
                mutations=SqliteResearchDocumentMutationRepository(session),
                get_framework=documents.latest,
                get_theory_plan=matches.get_confirmed_plan,
                get_cycle_snapshot=lambda user_id, task_id: cycle_application.current(
                    user_id=user_id,
                    task_id=task_id,
                ),
            )

    app.state.research_method_plan_application_scope = research_method_plan_application_scope

    @contextmanager
    def research_cycle_application_scope() -> Iterator[ResearchCycleApplication]:
        with resolved_database.session() as session:
            yield build_research_cycle_application(
                session,
                task_repository=SqliteResearchTaskRepository(session),
                material_repository=SqliteResearchMaterialRepository(session),
                matches=SqliteMatchRunRepository(session),
            )

    app.state.research_cycle_application_scope = research_cycle_application_scope

    @contextmanager
    def research_navigation_match_reader_scope() -> Iterator[SqliteMatchRunRepository]:
        with resolved_database.session() as session:
            yield SqliteMatchRunRepository(session)

    app.state.research_navigation_match_reader_scope = research_navigation_match_reader_scope

    def build_research_start_application(
        intake: ResearchIntakeResources,
    ) -> ResearchStartApplication:
        return ResearchStartApplication(
            proposals=intake.proposals,
            bindings=intake.conversations,
            tasks=intake.tasks,
            phenomena=intake.phenomena,
        )

    @contextmanager
    def research_start_application_scope() -> Iterator[ResearchStartApplication]:
        # Keep the in-process read/create/link sequence contiguous; database
        # uniqueness remains the cross-process duplicate-task backstop.
        with app.state.research_start_lock, resolved_database.session() as session:
            yield build_research_start_application(ResearchIntakeResources(session))

    app.state.research_start_application_scope = research_start_application_scope

    def build_research_document_application(
        session: Session, *, documents: ResearchDocumentService
    ) -> ResearchDocumentApplication:
        match_runs = SqliteMatchRunRepository(session)
        method_plans = SqliteMethodPlanRepository(session)
        method_plan_service = MethodPlanService(method_plans)
        matching_requests = SqliteMatchingRequestRepository(session)
        proposals = SqliteResearchDocumentProposalRepository(session)
        analysis_application = build_research_analysis_application(session)
        return ResearchDocumentApplication(
            documents=documents,
            mutations=SqliteResearchDocumentMutationRepository(session),
            **build_research_document_wiring(
                task_repository=SqliteResearchTaskRepository(session),
                match_runs=match_runs,
                matching_requests=matching_requests,
                proposals=proposals,
                read_formal_analysis=analysis_application.formal_handoff,
                method_plans=method_plans,
                method_plan_service=method_plan_service,
            ),
        )

    @contextmanager
    def research_document_application_scope() -> Iterator[ResearchDocumentApplication]:
        with resolved_database.session() as session:
            documents = ResearchDocumentService(
                repository=SqliteResearchDocumentRepository(session)
            )
            yield build_research_document_application(session, documents=documents)

    app.state.research_document_application_scope = research_document_application_scope

    @contextmanager
    def research_document_proposal_application_scope() -> Iterator[
        ResearchDocumentProposalApplication
    ]:
        with resolved_database.session() as session:
            documents = ResearchDocumentService(
                repository=SqliteResearchDocumentRepository(session)
            )
            match_runs = SqliteMatchRunRepository(session)
            method_plans = SqliteMethodPlanRepository(session)
            method_plan_service = MethodPlanService(method_plans)
            matching_requests = SqliteMatchingRequestRepository(session)
            proposal_repository = SqliteResearchDocumentProposalRepository(session)
            analysis_application = build_research_analysis_application(session)
            document_application = ResearchDocumentApplication(
                documents=documents,
                mutations=SqliteResearchDocumentMutationRepository(session),
                **build_research_document_wiring(
                    task_repository=SqliteResearchTaskRepository(session),
                    match_runs=match_runs,
                    matching_requests=matching_requests,
                    proposals=proposal_repository,
                    read_formal_analysis=analysis_application.formal_handoff,
                    method_plans=method_plans,
                    method_plan_service=method_plan_service,
                ),
            )
            yield ResearchDocumentProposalApplication(
                _build_research_document_proposal_service(
                    session=session,
                    repository=proposal_repository,
                    documents=documents,
                    document_application=document_application,
                ),
                research_tasks=SqliteResearchTaskRepository(session),
                mutations=SqliteResearchDocumentMutationRepository(session),
                invalidate_method_plan=(
                    lambda task_id, reason: method_plan_service.mark_stale_for_task(
                        task_id=task_id, reason=reason
                    )
                ),
            )

    app.state.research_document_proposal_application_scope = (
        research_document_proposal_application_scope
    )

    @contextmanager
    def disciplinary_agent_scope(
        *,
        teaching: bool = False,
        classroom_recipe: ClassroomPromptRecipe | None = None,
    ) -> Iterator[DisciplinaryAgentApplication]:
        from qunxue_api.adapters.sqlite.agent_theory_presentation import (
            SqliteTheoryPlanPresentations,
        )
        from qunxue_api.application.agent_research_workflow import _plan_display, _plan_hash

        with resolved_database.session() as session:
            intake = ResearchIntakeResources(session)
            conversation_repository = intake.conversations
            conversations = ConversationService(conversation_repository)
            task_repository = intake.task_repository
            task_service = intake.tasks
            phenomenon_service = intake.phenomena
            document_service = ResearchDocumentService(
                repository=SqliteResearchDocumentRepository(session)
            )
            match_runs = SqliteMatchRunRepository(session)
            method_plans = SqliteMethodPlanRepository(session)
            method_plan_service = MethodPlanService(method_plans)
            matching_requests = SqliteMatchingRequestRepository(session)
            proposal_repository = SqliteResearchDocumentProposalRepository(session)
            material_repository = SqliteResearchMaterialRepository(session)
            analysis_application = build_research_analysis_application(
                session,
                task_repository=task_repository,
            )
            model_context = bind_theory_model_context(
                has_owned_materials=material_repository.has_owned_materials,
                read_confirmed_analysis=analysis_application.confirmed_cycle_evidence,
            )
            matching_application = assemble_theory_matching_application(
                analysis_application=analysis_application,
                model_context=model_context,
                match_runs=match_runs,
                matching_requests=matching_requests,
                task_repository=task_repository,
                method_plan_service=method_plan_service,
                rollback=session.rollback,
                billing=None,
                commit=None,
            )
            research_start_application = build_research_start_application(intake)
            agent_research_workflow = AgentResearchWorkflow(
                bindings=conversation_repository,
                tasks=task_service,
                task_repository=task_repository,
                phenomena=phenomenon_service,
                matching=matching_application,
                research_start=research_start_application,
                allows_model_phenomenon=model_context.allows_phenomenon,
                allows_saved_model_result=model_context.allows_saved_result,
                requires_human_theory_plan_receipt=(
                    lambda: resolved_settings.theory_plan_receipt_application_canary
                ),
            )
            document_application = ResearchDocumentApplication(
                documents=document_service,
                mutations=SqliteResearchDocumentMutationRepository(session),
                **build_research_document_wiring(
                    task_repository=task_repository,
                    match_runs=match_runs,
                    matching_requests=matching_requests,
                    proposals=proposal_repository,
                    read_formal_analysis=analysis_application.formal_handoff,
                    method_plans=method_plans,
                    method_plan_service=method_plan_service,
                ),
            )
            proposal_service = _build_research_document_proposal_service(
                session=session,
                repository=proposal_repository,
                documents=document_service,
                document_application=document_application,
            )
            # A key in the local .env opts the independent Agent into a real
            # OpenAI-compatible runtime while keeping the deterministic runner
            # as the zero-config development default.
            agent_runtime_mode = _effective_model_runtime_mode(resolved_settings)
            use_real_agent = agent_runtime_mode != "mock"
            billing = app.state.billing_operations.bound_to(session) if use_real_agent else None
            if not use_real_agent:
                runner = DeterministicKnowledgeRunner()
            else:
                agent_endpoints = app.state.model_endpoints
                if not agent_endpoints:
                    raise ValueError(
                        "QUNXUE_MODEL_BASE_URL and QUNXUE_MODEL_NAME are required for Agent runtime"
                    )
                primary_endpoint = agent_endpoints[0]
                runner = PydanticAIKnowledgeRunner(
                    base_url=primary_endpoint.base_url,
                    api_key=primary_endpoint.api_key,
                    model=primary_endpoint.model,
                    fallback_endpoints=tuple(
                        (endpoint.base_url, endpoint.api_key, endpoint.model)
                        for endpoint in agent_endpoints[1:]
                    ),
                    timeout_seconds=resolved_settings.model_timeout_seconds,
                    extra_headers=primary_endpoint.extra_headers,
                    fallback_model_settings={
                        endpoint.endpoint_id: {
                            "extra_headers": dict(endpoint.extra_headers),
                            **(
                                {"openai_store": endpoint.store}
                                if endpoint.store is not None
                                else {}
                            ),
                        }
                        for endpoint in agent_endpoints[1:]
                    },
                    reasoning_effort=resolved_settings.model_reasoning_effort,
                    route_executor=app.state.model_router,
                    direct_task=teaching,
                    require_billing=use_real_agent,
                )
            from qunxue_api.adapters.research_agent.roadshow_runner import RoadshowRunner

            unwrapped_runner = runner
            runner = RoadshowRunner.wrap(unwrapped_runner)
            # Wrapped runs may use an authored report and a different audit prompt.
            # Leave their provenance unknown rather than attributing the normal recipe.
            initial_prompt_manifest = (
                getattr(unwrapped_runner, "initial_prompt_manifest", None)
                if use_real_agent and runner is unwrapped_runner
                else None
            )
            if teaching and classroom_recipe is not None and initial_prompt_manifest is not None:
                runner_manifest = initial_prompt_manifest
                fragments = classroom_recipe.fragments

                def bound_classroom_manifest() -> AgentPromptManifest | None:
                    return classroom_prompt_manifest(runner_manifest(), fragments)

                initial_prompt_manifest = bound_classroom_manifest
            try:
                yield DisciplinaryAgentApplication(
                    shared_references=SharedKnowledgeReferences(
                        SharedKnowledgeApplication(
                            SqliteSharedKnowledgeRepository(session), parser=parse_material
                        ),
                        app.state.knowledge_retriever,
                    ),
                    memory_tools_factory=lambda **scope: AgentMemoryTools(
                        memory_service_scope, **scope
                    ),
                    conversations=conversations,
                    runner=runner,
                    initial_prompt_manifest=initial_prompt_manifest,
                    teaching=teaching,
                    billing=billing,
                    rollback=session.rollback,
                    credits=None,
                    atomic=billing.atomic if billing is not None else session.begin_nested,
                    ensure_research_draft=(
                        lambda **payload: (
                            research_start_application.ensure_draft_project(**payload).task_id
                        )
                    ),
                    bind_research_draft=(
                        lambda **payload: (
                            research_start_application.bind_material_first_draft(**payload).task_id
                        )
                    ),
                    tools_factory=lambda: ResearchDocumentToolRegistry(
                        theory_presentations=SqliteTheoryPlanPresentations(
                            session,
                            tasks=task_repository,
                            owned_match=matching_application.get,
                            allows_match=model_context.allows_saved_result,
                        ),
                        canonical_draft=lambda match, content: (
                            _plan_hash(match, content), _plan_display(match, content),
                        ),
                        frontier=app.state.frontier_agent_service,
                        catalog=app.state.knowledge_catalog,
                        retriever=app.state.knowledge_retriever,
                        web_read_enabled=resolved_settings.web_read_enabled,
                        web_research=OpenWebResearchClient(
                            search_provider=resolved_settings.web_search_provider,
                            search_api_key=(
                                resolved_settings.web_search_api_key.get_secret_value()
                                if resolved_settings.web_search_api_key
                                else None
                            ),
                            search_base_url=resolved_settings.web_search_base_url,
                            profile=resolved_settings.web_search_profile,
                            allowed_domains=resolved_settings.web_search_allowed_domains,
                            search_timeout_seconds=(resolved_settings.web_search_timeout_seconds),
                            reranker=app.state.knowledge_retriever,
                        ),
                        documents=document_application,
                        proposals=proposal_service,
                        workflow=agent_research_workflow,
                        materials=material_repository,
                        material_search=SqliteResearchMaterialSearchRepository(session),
                        material_vector_cache_factory=lambda **scope: SqliteMaterialVectorCache(
                            session, **scope
                        ),
                        analysis=analysis_application,
                        allows_saved_model_result=model_context.allows_saved_result,
                        has_unattributed_model_history=(
                            conversation_repository.has_unattributed_model_history
                        ),
                    ),
                )
            except Exception:
                # A failed model turn is an auditable run that must survive the
                # request rollback so the same idempotency key can retry safely.
                session.commit()
                raise

    app.state.disciplinary_agent_scope = disciplinary_agent_scope
    app.state.execute_teaching = model_material_access_scope()(TeachingExecution(
        teaching_scope,
        lambda recipe: disciplinary_agent_scope(teaching=True, classroom_recipe=recipe),
        lambda value: TeachingResult.model_validate(value).model_dump(mode="json"),
    ))

    @contextmanager
    def memory_service_scope():
        with resolved_database.session() as memory_session:
            repository = SqliteMemoryRepository(memory_session)
            yield MemoryService(repository, model_items=repository.list_for_model)

    app.state.memory_service_scope = memory_service_scope
    # These capabilities may spend the operator's budget even at zero user balance.
    operator_policies = {
        phase: "operator"
        for phase in ("memory_overview", "memory_learning", "course_knowledge")
        if phase_policies.get(phase) == "operator"
    }
    operator_billing = app.state.billing_operations if billing_runtime else None

    overview_generator = None
    if operator_billing is not None and "memory_overview" in operator_policies:
        endpoint = model_endpoints[0]
        overview_generator = PydanticMemoryOverview(
            base_url=endpoint.base_url,
            api_key=endpoint.api_key,
            model=endpoint.model,
            extra_headers=endpoint.extra_headers,
            timeout_seconds=min(resolved_settings.model_timeout_seconds, 45),
        )
    app.state.memory_overview = MemoryOverview(
        overview_generator, billing=operator_billing if overview_generator is not None else None
    )

    @contextmanager
    def memory_learning_scope():
        with resolved_database.session() as memory_session:
            yield SqliteMemoryLearningRepository(memory_session)

    memory_extractor = None
    if (
        operator_billing is not None
        and "memory_learning" in operator_policies
        and resolved_settings.memory_learning_enabled
    ):
        memory_endpoint = model_endpoints[0]
        memory_extractor = PydanticMemoryExtractor(
            base_url=memory_endpoint.base_url,
            api_key=memory_endpoint.api_key,
            model=memory_endpoint.model,
            extra_headers=memory_endpoint.extra_headers,
            timeout_seconds=min(resolved_settings.model_timeout_seconds, 45),
        )
    app.state.memory_worker = MemoryLearningWorker(
        memory_learning_scope,
        extractor=memory_extractor,
        billing=operator_billing if memory_extractor is not None else None,
        idle_seconds=resolved_settings.memory_learning_idle_seconds,
        daily_calls=resolved_settings.memory_learning_daily_calls,
        daily_tokens=resolved_settings.memory_learning_daily_tokens,
    )
    course_embedder = None
    if resolved_settings.embedding_model and resolved_settings.embedding_api_key:
        course_embedder = OpenAICompatibleEmbeddingProvider(
            base_url=resolved_settings.embedding_base_url,
            api_key=resolved_settings.embedding_api_key.get_secret_value(),
            model=resolved_settings.embedding_model,
            timeout_seconds=resolved_settings.embedding_timeout_seconds,
        )
    course_generator = (
        CourseKnowledgeGenerator(model_endpoints, route_executor=app.state.model_router)
        if operator_billing is not None and "course_knowledge" in operator_policies
        else None
    )
    app.state.course_organization_worker = CourseOrganizationWorker(
        resolved_database,
        generate=course_generator,
        embedder=course_embedder,
        embedding_model=resolved_settings.embedding_model,
        billing=operator_billing if course_generator is not None else None,
    )
    app.include_router(shared_knowledge_router)
    app.include_router(teaching_router)
    app.include_router(memories_router)
    app.state.identity_service_scope = identity_service_scope
    app.state.reserve_session_request = reserve_session_request
    app.include_router(health_router)
    app.include_router(frontier_router)
    app.include_router(session_router)
    app.include_router(research_tasks_router)
    app.include_router(research_documents_router)
    app.include_router(research_materials_router)
    app.include_router(transcription_router)
    app.include_router(professional_materials_router)
    app.include_router(research_method_router)
    app.include_router(research_analysis_router)
    app.include_router(research_batch_coding_router)
    app.include_router(research_cycle_router)
    app.include_router(research_exchange_router)
    app.include_router(phenomena_router)
    app.include_router(phenomenon_examples_router)
    app.include_router(material_intakes_router)
    app.include_router(knowledge_router)
    app.include_router(matching_router)
    app.include_router(frameworks_router)
    from qunxue_api.api.routes.roadshow import router as roadshow_router

    app.include_router(roadshow_router)
    app.include_router(agent_router)

    from qunxue_api.adapters.sqlite.agent_theory_plan_confirmation import (
        SqliteTheoryPlanConfirmationStore,
    )
    from qunxue_api.adapters.sqlite.agent_theory_plan_receipt_application import (
        SqliteTheoryPlanReceiptApplicationStore,
    )
    from qunxue_api.api.routes.agent_theory_plan_confirmation import (
        router as theory_plan_confirmation_router,
    )
    from qunxue_api.application.agent_theory_plan_confirmation import (
        TheoryPlanConfirmationApplication,
    )
    from qunxue_api.application.agent_theory_plan_receipt_application import (
        TheoryPlanReceiptApplication,
        TheoryPlanReceiptApplicationStore,
    )
    from qunxue_api.modules.agent_conversation import TheoryPlanConfirmationStore

    def receipt_matching_context(session: Session) -> TheoryModelContext:
        return bind_theory_model_context(
            has_owned_materials=SqliteResearchMaterialRepository(session).has_owned_materials,
            read_confirmed_analysis=build_research_analysis_application(
                session,
            ).confirmed_cycle_evidence,
        )

    @contextmanager
    def theory_plan_confirmation_transaction(
        immediate: bool,
    ) -> Iterator[TheoryPlanConfirmationStore]:
        with resolved_database.session(immediate=immediate) as session:
            yield SqliteTheoryPlanConfirmationStore(
                session, allows_match=receipt_matching_context(session).allows_saved_result,
            )

    @contextmanager
    def theory_plan_receipt_application_transaction() -> Iterator[
        tuple[TheoryPlanReceiptApplicationStore, TheoryMatchingApplication]
    ]:
        with resolved_database.session(immediate=True) as session:
            matching_application, model_context = build_request_theory_matching_application(
                session, rollback=None, billing=None, commit=None
            )
            yield (
                SqliteTheoryPlanReceiptApplicationStore(
                    session, allows_match=model_context.allows_saved_result,
                ),
                matching_application,
            )

    app.state.theory_plan_confirmation_application = TheoryPlanConfirmationApplication(
        theory_plan_confirmation_transaction
    )
    app.state.theory_plan_receipt_application = TheoryPlanReceiptApplication(
        theory_plan_receipt_application_transaction,
    )
    app.include_router(theory_plan_confirmation_router)

    @app.exception_handler(ResearchTaskNotFound)
    async def handle_research_task_not_found(
        _request: Request,
        error: ResearchTaskNotFound,
    ) -> JSONResponse:
        body = ErrorResponse(
            error=ErrorDetail(
                code=error.code,
                message=str(error),
                trace_id=str(uuid4()),
            )
        )
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(ResearchStartProposalNotFound)
    async def handle_research_start_proposal_not_found(
        _request: Request,
        error: ResearchStartProposalNotFound,
    ) -> JSONResponse:
        body = ErrorResponse(
            error=ErrorDetail(
                code=ErrorCode.RESEARCH_START_PROPOSAL_NOT_FOUND,
                message=str(error),
                trace_id=str(uuid4()),
            )
        )
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(ResearchStartIdempotencyConflict)
    @app.exception_handler(ResearchStartProposalConflict)
    @app.exception_handler(ResearchStartSourceIncomplete)
    async def handle_research_start_conflict(
        _request: Request,
        error: Exception,
    ) -> JSONResponse:
        code = {
            ResearchStartIdempotencyConflict: ErrorCode.RESEARCH_START_IDEMPOTENCY_CONFLICT,
            ResearchStartProposalConflict: ErrorCode.RESEARCH_START_PROPOSAL_CONFLICT,
            ResearchStartSourceIncomplete: ErrorCode.RESEARCH_START_SOURCE_INCOMPLETE,
        }[type(error)]
        body = ErrorResponse(
            error=ErrorDetail(code=code, message=str(error), trace_id=str(uuid4()))
        )
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(SharedKnowledgeValidationError)
    async def handle_shared_validation(_request: Request, error):
        body = ErrorResponse(
            error=ErrorDetail(
                code=ErrorCode.VALIDATION_ERROR, message=str(error), trace_id=str(uuid4())
            )
        )
        return JSONResponse(status_code=422, content=body.model_dump(mode="json"))

    @app.exception_handler(SharedKnowledgeUnavailable)
    @app.exception_handler(SharedKnowledgeForbidden)
    async def handle_shared_knowledge_error(_request: Request, error):
        forbidden = isinstance(error, SharedKnowledgeForbidden)
        body = ErrorResponse(
            error=ErrorDetail(
                code=ErrorCode.FORBIDDEN if forbidden else ErrorCode.NOT_FOUND,
                message=str(error),
                trace_id=str(uuid4()),
            )
        )
        return JSONResponse(
            status_code=403 if forbidden else 404, content=body.model_dump(mode="json")
        )

    @app.exception_handler(ConversationNotFound)
    async def handle_agent_conversation_not_found(
        request: Request,
        _error: ConversationNotFound,
    ) -> JSONResponse:
        body = ErrorResponse(
            error=ErrorDetail(
                code=ErrorCode.NOT_FOUND,
                message="对话不存在或无权访问。",
                trace_id=public_error_trace(request, agent_only=True),
            )
        )
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content=body.model_dump(mode="json"),
        )

    def public_error_trace(request: Request, *, agent_only: bool = False) -> str:
        operation = getattr(request.scope.get("route"), "operation_id", None)
        if operation in CONVERSATION_CORRELATED_OPERATIONS or (not agent_only and operation in {
            "send_registration_code",
            "login_session",
            "get_current_session",
            "logout_session",
        }):
            return request_id_for(request)
        return str(uuid4())

    @app.exception_handler(Exception)
    async def handle_unhandled_error(request: Request, _error: Exception) -> PlainTextResponse:
        # Keep Starlette's default production response, with the generated ID.
        # ServerErrorMiddleware still chooses its own traceback response in debug mode.
        return PlainTextResponse(
            "Internal Server Error",
            status_code=500,
            headers={REQUEST_ID_HEADER: request_id_for(request)},
        )

    @app.exception_handler(IdentityError)
    async def handle_identity_error(
        request: Request,
        error: IdentityError,
    ) -> JSONResponse:
        if isinstance(error, VerificationCodeRateLimited):
            status_code = status.HTTP_429_TOO_MANY_REQUESTS
        elif isinstance(error, EmailDeliveryUnavailable):
            status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        elif isinstance(error, EmailAlreadyRegistered):
            status_code = status.HTTP_409_CONFLICT
        elif isinstance(error, (InvalidEmail, InvalidVerificationCode)):
            status_code = status.HTTP_422_UNPROCESSABLE_CONTENT
        else:
            status_code = status.HTTP_401_UNAUTHORIZED
        code = {
            status.HTTP_401_UNAUTHORIZED: ErrorCode.UNAUTHENTICATED,
            status.HTTP_429_TOO_MANY_REQUESTS: ErrorCode.EMAIL_VERIFICATION_RATE_LIMITED,
            status.HTTP_503_SERVICE_UNAVAILABLE: ErrorCode.EMAIL_DELIVERY_UNAVAILABLE,
        }.get(status_code, ErrorCode.VALIDATION_ERROR)
        body = ErrorResponse(
            error=ErrorDetail(
                code=code,
                message=str(error),
                trace_id=public_error_trace(request),
            )
        )
        response = JSONResponse(
            status_code=status_code,
            content=body.model_dump(mode="json"),
        )
        if isinstance(error, VerificationCodeRateLimited):
            response.headers["Retry-After"] = str(error.retry_after_seconds)
        if isinstance(error, Unauthenticated):
            response.delete_cookie(
                resolved_settings.session_cookie_name,
                path="/",
                secure=resolved_settings.session_cookie_secure,
                httponly=True,
                samesite=resolved_settings.session_cookie_samesite,
            )
        return response

    @app.exception_handler(ModelInvocationError)
    async def handle_model_invocation_error(
        _request: Request,
        error: ModelInvocationError,
    ) -> JSONResponse:
        public_code, response_status = {
            "model_timeout": (
                ErrorCode.MODEL_TIMEOUT,
                status.HTTP_503_SERVICE_UNAVAILABLE,
            ),
            "model_unavailable": (
                ErrorCode.MODEL_TIMEOUT,
                status.HTTP_503_SERVICE_UNAVAILABLE,
            ),
            "model_rate_limited": (
                ErrorCode.MODEL_TIMEOUT,
                status.HTTP_429_TOO_MANY_REQUESTS,
            ),
            "model_invalid_output": (
                ErrorCode.INTERNAL_SERVER_ERROR,
                status.HTTP_502_BAD_GATEWAY,
            ),
            "model_request_rejected": (
                ErrorCode.INTERNAL_SERVER_ERROR,
                status.HTTP_502_BAD_GATEWAY,
            ),
            "no_reliable_candidate": (
                ErrorCode.NO_RELIABLE_CANDIDATE,
                status.HTTP_409_CONFLICT,
            ),
            "insufficient_sources": (
                ErrorCode.INSUFFICIENT_SOURCES,
                status.HTTP_409_CONFLICT,
            ),
        }[error.code]
        body = ErrorResponse(
            error=ErrorDetail(
                code=public_code,
                message=str(error),
                trace_id=str(error.trace_id),
            )
        )
        return JSONResponse(
            status_code=response_status,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(MemoryValidationError)
    async def handle_memory_validation_error(
        _request: Request, error: MemoryValidationError
    ) -> JSONResponse:
        body = ErrorResponse(
            error=ErrorDetail(code="validation_error", message=str(error), trace_id=str(uuid4()))
        )
        return JSONResponse(status_code=422, content=body.model_dump(mode="json"))

    @app.exception_handler(RequestValidationError)
    async def handle_request_validation_error(
        request: Request,
        _error: RequestValidationError,
    ) -> JSONResponse:
        body = ErrorResponse(
            error=ErrorDetail(
                code="validation_error",
                message="Request validation failed.",
                trace_id=public_error_trace(request),
            )
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        request: Request,
        error: StarletteHTTPException,
    ) -> JSONResponse:
        code, message = {
            status.HTTP_401_UNAUTHORIZED: (
                ErrorCode.UNAUTHENTICATED,
                "Authentication required.",
            ),
            status.HTTP_404_NOT_FOUND: (
                ErrorCode.NOT_FOUND,
                "Resource not found.",
            ),
            status.HTTP_405_METHOD_NOT_ALLOWED: (
                ErrorCode.METHOD_NOT_ALLOWED,
                "Method not allowed.",
            ),
        }.get(
            error.status_code,
            (
                ErrorCode.VALIDATION_ERROR
                if error.status_code < 500
                else ErrorCode.INTERNAL_SERVER_ERROR,
                "Request failed." if error.status_code < 500 else "Internal server error.",
            ),
        )
        body = ErrorResponse(
            error=ErrorDetail(
                code=code,
                message=message,
                trace_id=public_error_trace(request),
            )
        )
        return JSONResponse(
            status_code=error.status_code,
            headers=error.headers,
            content=body.model_dump(mode="json"),
        )

    if resolved_settings.account_initial_admin_password is not None:
        provision_initial_administrator(
            database=resolved_database,
            password_hasher=password_hasher,
            email=resolved_settings.account_initial_admin_email,
            password=resolved_settings.account_initial_admin_password.get_secret_value(),
        )

    if (
        resolved_settings.account_signing_key is not None
        or resolved_settings.account_initial_admin_password is not None
    ):
        install_account_management(
            app,
            database=resolved_database,
            password_hasher=password_hasher,
        )

    return app


def _retriever_from_settings(settings: Settings) -> HybridRetriever | None:
    configured_values = (
        settings.embedding_base_url,
        settings.embedding_api_key,
        settings.embedding_model,
        settings.reranker_base_url,
        settings.reranker_api_key,
        settings.reranker_model,
    )
    has_partial_configuration = any(value is not None for value in configured_values)
    if not has_partial_configuration and (
        settings.runtime_mode == "mock" or settings.has_model_api_key
    ):
        return None
    config = settings.require_retrieval_config()
    embedder = OpenAICompatibleEmbeddingProvider(
        base_url=config.embedding_base_url,
        api_key=config.embedding_api_key.get_secret_value(),
        model=config.embedding_model,
        timeout_seconds=config.embedding_timeout_seconds,
    )
    reranker = SiliconFlowRerankerProvider(
        base_url=config.reranker_base_url,
        api_key=config.reranker_api_key.get_secret_value(),
        model=config.reranker_model,
        timeout_seconds=config.reranker_timeout_seconds,
    )
    return HybridRetriever(
        index=SqliteRetrievalIndex(config.index_path),
        embedder=embedder,
        embedding_model=config.embedding_model,
        chunk_schema_version=RETRIEVAL_CORPUS_SCHEMA_VERSION,
        reranker=reranker,
        reranker_model=config.reranker_model,
        min_rerank_score=config.min_rerank_score,
        min_lexical_score=config.min_lexical_score,
        recall_limit=config.recall_limit,
    )


def _model_provider_from_settings(
    *,
    settings: Settings,
    builtin_case_catalog: BuiltInCaseCatalog,
    database: Database,
    endpoints: tuple[ModelEndpoint, ...],
    probe_transport: httpx.AsyncBaseTransport | None,
) -> tuple[
    ModelProvider,
    ModelRouteExecutor | None,
    SqliteModelAttemptRecorder | None,
]:
    runtime_mode = _effective_model_runtime_mode(settings)
    if runtime_mode == "mock":
        return create_deterministic_mock_provider(catalog=builtin_case_catalog), None, None
    if not endpoints:
        raise ValueError(
            "QUNXUE_MODEL_BASE_URL (model_base_url) and "
            "QUNXUE_MODEL_NAME (model_name) are required outside mock mode"
        )

    providers: tuple[ProbeableModelProvider, ...] = tuple(
        OpenAICompatibleModelProvider(
            require_billing=True,
            base_url=endpoint.base_url,
            api_key=endpoint.api_key,
            model=endpoint.model,
            timeout_seconds=endpoint.timeout_seconds,
            capability_tier=runtime_mode,
            extra_headers=dict(endpoint.extra_headers),
            store=endpoint.store,
            probe_transport=probe_transport,
        )
        for endpoint in endpoints
    )
    attempt_recorder = SqliteModelAttemptRecorder(database)
    router = ModelRouteExecutor(endpoints=endpoints, recorder=attempt_recorder)
    return (
        RoutedModelProvider(providers=providers, router=router),
        router,
        attempt_recorder,
    )


def _model_endpoints_from_settings(settings: Settings) -> tuple[ModelEndpoint, ...]:
    headers = _model_headers_from_settings(settings)
    return tuple(
        ModelEndpoint(
            endpoint_id=endpoint.endpoint_id,
            base_url=endpoint.base_url,
            api_key=(endpoint.api_key.get_secret_value() if endpoint.api_key is not None else None),
            model=endpoint.model,
            timeout_seconds=endpoint.timeout_seconds,
            provider="openai-compatible",
            extra_headers=(
                dict(headers)
                if endpoint.extra_headers is None
                else {
                    name: value.get_secret_value() for name, value in endpoint.extra_headers.items()
                }
            ),
            store=endpoint.store,
        )
        for endpoint in settings.resolved_model_endpoints()
    )


def _billing_runtime(
    settings: Settings, database: Database, endpoints: tuple[ModelEndpoint, ...]
) -> DurableBilling:
    return DurableBilling(
        database.engine,
        price_book=product_price_book(
            endpoints,
            model_aliases=settings.billing_model_aliases,
            usage_policy_overrides=settings.billing_usage_policies,
        ),
        max_attempt_pico=(settings.billing_max_attempt_usd_micro or ATTEMPT_USD_MICRO)
        * PICO_PER_MICRO,
        max_operation_pico=(settings.billing_max_operation_usd_micro or OPERATION_USD_MICRO)
        * PICO_PER_MICRO,
        daily_budget_pico=(settings.billing_daily_budget_usd_micro or DAILY_USD_MICRO)
        * PICO_PER_MICRO,
        agent_daily_budget_pico=_pico_limit(settings.billing_agent_daily_budget_usd_micro),
        agent_user_daily_budget_pico=_pico_limit(settings.billing_agent_user_daily_budget_usd_micro),
        max_attempts=settings.billing_max_attempts,
    )


def _pico_limit(usd_micro: int | None) -> int | None:
    return usd_micro * PICO_PER_MICRO if usd_micro is not None else None


def _effective_model_runtime_mode(settings: Settings) -> str:
    """Resolve the runtime selected by the actual model credentials."""

    if settings.runtime_mode == "mock" and settings.has_model_api_key:
        return "base"
    return settings.runtime_mode


def _model_headers_from_settings(settings: Settings) -> dict[str, str]:
    headers = {
        name: value.get_secret_value() for name, value in settings.model_extra_headers.items()
    }
    if settings.runtime_mode == "sft" and settings.model_sft_resource_id is not None:
        header_name = settings.model_sft_resource_header
        if header_name.lower() in {name.lower() for name in headers}:
            raise ValueError("SFT resource header duplicates a model extension header")
        headers[header_name] = settings.model_sft_resource_id.get_secret_value()
    return headers


def create_frontier_worker(
    settings: Settings, store: SqliteFrontierStore, corpus: dict | None = None
):
    """Explicit CLI-only worker composition; app startup never starts frontier jobs."""
    from qunxue_api.adapters.frontier_models import (
        FrontierExtractor,
        FrontierModelConfig,
        FrontierVerifier,
    )
    from qunxue_api.adapters.frontier_sources import (
        SOURCE_DEFINITIONS,
        DisabledSourceAdapter,
        LocalCorpusSourceAdapter,
    )
    from qunxue_api.application.frontier_pipeline import FrontierWorker

    def config(role: str):
        key = getattr(settings, f"frontier_{role}_api_key")
        return FrontierModelConfig(
            base_url=getattr(settings, f"frontier_{role}_base_url"),
            api_key=key.get_secret_value() if key else None,
            model=getattr(settings, f"frontier_{role}_model"),
            allow_network=settings.frontier_allow_model_network,
        )

    return FrontierWorker(
        store=store,
        extractor=FrontierExtractor(config("extractor")),
        verifier=FrontierVerifier(config("verifier")),
        sources={
            row[0]: (
                LocalCorpusSourceAdapter(row[0], row[1], corpus["records"])
                if corpus is not None
                else DisabledSourceAdapter(row[0], row[-1])
            )
            for row in SOURCE_DEFINITIONS
        },
        topic_service=FrontierService(store),
        vector_index=_create_frontier_vector_index(settings, store),
    )


def _create_frontier_vector_index(settings: Settings, store: SqliteFrontierStore):
    key = settings.frontier_embedding_api_key
    provider = FrontierEmbeddingProvider(
        FrontierEmbeddingConfig(
            base_url=settings.frontier_embedding_base_url,
            api_key=key.get_secret_value() if key else None,
            model=settings.frontier_embedding_model,
            allow_network=settings.frontier_allow_model_network,
        )
    )
    return FrontierVectorIndex(store, provider)
