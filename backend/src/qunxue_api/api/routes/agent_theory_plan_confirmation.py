from collections.abc import Awaitable, Callable
from ipaddress import ip_address
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.datastructures import URL

from qunxue_api.api.contracts.agent_theory_plan_confirmation import (
    AgentTheoryPlanConfirmationCapabilityResponse,
    AgentTheoryPlanConfirmationReceiptResponse,
    IssueAgentTheoryPlanConfirmationReceiptRequest,
    RevokeAgentTheoryPlanConfirmationReceiptRequest,
)
from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.csrf import _origin
from qunxue_api.api.dependencies import CurrentSessionDependency
from qunxue_api.api.request_id import REQUEST_ID_RESPONSE, request_id_for
from qunxue_api.api.routes.stubs import IdempotencyKey
from qunxue_api.application.agent_theory_plan_confirmation import TheoryPlanConfirmationApplication
from qunxue_api.modules.agent_conversation import (
    TheoryPlanConfirmationConflict,
    TheoryPlanConfirmationIdempotencyConflict,
    TheoryPlanConfirmationScope,
    TheoryPlanConfirmationScopeNotFound,
)
from qunxue_api.modules.identity import Unauthenticated


class _ConfirmationReceiptRoute(APIRoute):
    """These writes require positive same-origin proof, beyond the global legacy policy."""

    def get_route_handler(self) -> Callable[[Request], Awaitable[Response]]:
        downstream = super().get_route_handler()

        async def handle(request: Request) -> Response:
            if request.method == "POST":
                if not _enabled(request):
                    return _not_found(request)
                origins = request.headers.getlist("origin")
                target = URL(scope=request.scope)
                target_origin = _origin(f"{target.scheme}://{target.netloc}")
                if (
                    len(origins) != 1
                    or target_origin is None
                    or _origin(origins[0]) != target_origin
                ):
                    return _error(request, 403, ErrorCode.FORBIDDEN, "请求来源不受信任。")
                content_type = request.headers.get("content-type", "").partition(";")[0]
                if content_type.strip().lower() != "application/json":
                    return _error(request, 415, ErrorCode.VALIDATION_ERROR, "请求须使用 JSON。")
            try:
                return await downstream(request)
            except Unauthenticated:
                return _error(request, 401, ErrorCode.UNAUTHENTICATED, "请先登录。")
            except TheoryPlanConfirmationScopeNotFound:
                return _not_found(request)
            except TheoryPlanConfirmationIdempotencyConflict:
                return _error(request, 409, ErrorCode.IDEMPOTENCY_CONFLICT,
                              "本版已有回执或请求不可重用。请重新核对。")
            except TheoryPlanConfirmationConflict:
                return _error(request, 409, ErrorCode.CONFLICT,
                              "当前展示的方案已变更或不可确认。请重新核对。")
            except RequestValidationError:
                return _error(request, 422, ErrorCode.VALIDATION_ERROR, "请求格式不正确。")

        return handle


def _enabled(request: Request) -> bool:
    settings = request.app.state.settings
    # This B-only path does not retire the existing save tool. Keep the
    # explicit canary unavailable to public/reverse-proxied or model-backed
    # requests until the separate receipt-consuming gate (R32c) is delivered.
    if not settings.agent_theory_plan_confirmation_receipts_enabled:
        return False
    return (
        settings.runtime_mode == "mock"
        and _loopback(request.url.hostname)
        and _loopback(request.client.host if request.client is not None else None)
    )


def _loopback(host: str | None) -> bool:
    try:
        return host is not None and ip_address(host).is_loopback
    except ValueError:
        return False


def _not_found(request: Request) -> JSONResponse:
    return _error(request, 404, ErrorCode.NOT_FOUND, "确认回执不可用。")


def _error(request: Request, status_code: int, code: ErrorCode, message: str) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorDetail(code=code, message=message, trace_id=request_id_for(request))
    )
    return JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))


def _application(request: Request) -> TheoryPlanConfirmationApplication:
    return request.app.state.theory_plan_confirmation_application


ApplicationDependency = Annotated[TheoryPlanConfirmationApplication, Depends(_application)]
_ERROR = {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE}
_ROUTER_WRITE_ERRORS = {403: _ERROR, 415: _ERROR}

router = APIRouter(
    prefix="/api/agent/conversations/{conversation_id}/theory-plan-confirmation-receipts",
    tags=["agent"],
    route_class=_ConfirmationReceiptRoute,
    responses={401: _ERROR, 404: _ERROR, 422: _ERROR},
)


@router.get(
    "/capability",
    operation_id="get_agent_theory_plan_confirmation_capability",
    response_model=AgentTheoryPlanConfirmationCapabilityResponse,
)
def get_capability(
    request: Request, conversation_id: UUID, task_id: UUID, current: CurrentSessionDependency,
    application: ApplicationDependency,
) -> AgentTheoryPlanConfirmationCapabilityResponse:
    scope = TheoryPlanConfirmationScope(current.user.user_id, conversation_id, task_id)
    application.require_owned_scope(scope, current.session.session_id)
    return AgentTheoryPlanConfirmationCapabilityResponse(enabled=_enabled(request))


@router.post(
    "",
    operation_id="issue_agent_theory_plan_confirmation_receipt",
    response_model=AgentTheoryPlanConfirmationReceiptResponse,
    status_code=201,
    responses={
        **_ROUTER_WRITE_ERRORS,
        200: {"model": AgentTheoryPlanConfirmationReceiptResponse},
        409: _ERROR,
    },
)
def issue_receipt(
    response: Response, conversation_id: UUID,
    payload: IssueAgentTheoryPlanConfirmationReceiptRequest,
    idempotency_key: IdempotencyKey, current: CurrentSessionDependency,
    application: ApplicationDependency,
) -> AgentTheoryPlanConfirmationReceiptResponse:
    scope = TheoryPlanConfirmationScope(current.user.user_id, conversation_id, payload.task_id)
    receipt, created = application.issue(
        scope, current.session.session_id, payload.shown.to_domain(), idempotency_key
    )
    response.status_code = 201 if created else 200
    return AgentTheoryPlanConfirmationReceiptResponse.model_validate(receipt)


@router.post(
    "/{receipt_id}/revoke",
    operation_id="revoke_agent_theory_plan_confirmation_receipt",
    response_model=AgentTheoryPlanConfirmationReceiptResponse,
    responses=_ROUTER_WRITE_ERRORS,
)
def revoke_receipt(
    conversation_id: UUID, receipt_id: UUID,
    payload: RevokeAgentTheoryPlanConfirmationReceiptRequest,
    _idempotency_key: IdempotencyKey, current: CurrentSessionDependency,
    application: ApplicationDependency,
) -> AgentTheoryPlanConfirmationReceiptResponse:
    scope = TheoryPlanConfirmationScope(current.user.user_id, conversation_id, payload.task_id)
    result = application.revoke(scope, current.session.session_id, receipt_id)
    return AgentTheoryPlanConfirmationReceiptResponse.model_validate(result)
