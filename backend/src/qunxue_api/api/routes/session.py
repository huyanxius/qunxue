from uuid import uuid4

from fastapi import APIRouter, Request, Response, status
from fastapi.responses import JSONResponse

from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.contracts.session import (
    LoginSessionRequest,
    LogoutSessionResponse,
    RegisterSessionRequest,
    RegistrationCodeRequest,
    RegistrationCodeResponse,
    SessionResponse,
    SessionStatus,
)
from qunxue_api.api.dependencies import (
    CurrentSessionDependency,
    IdentityServiceDependency,
)
from qunxue_api.api.request_id import REQUEST_ID_RESPONSE, request_id_for
from qunxue_api.api.routes.stubs import IdempotencyKey
from qunxue_api.modules.identity import (
    AuthenticatedSession,
    InvalidVerificationCode,
    SessionGrant,
    VerificationCodeRateLimited,
)

router = APIRouter(
    prefix="/api/session",
    tags=["session"],
    responses={422: {"model": ErrorResponse}},
)

_SESSION_RATE_LIMIT_RESPONSE = {
    "model": ErrorResponse,
    "headers": {
        **REQUEST_ID_RESPONSE,
        "Retry-After": {
            "description": "Seconds until another request can be attempted.",
            "schema": {"type": "integer", "minimum": 0},
        },
    },
}


@router.post(
    "/registration-code",
    operation_id="send_registration_code",
    response_model=RegistrationCodeResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        202: {"headers": REQUEST_ID_RESPONSE},
        422: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        429: _SESSION_RATE_LIMIT_RESPONSE,
        503: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
    },
)
def send_registration_code(
    payload: RegistrationCodeRequest,
    request: Request,
    _idempotency_key: IdempotencyKey,
    service: IdentityServiceDependency,
) -> RegistrationCodeResponse:
    if request.app.state.reserve_session_request(
        scope="registration", email=payload.email,
        client_key=request.client.host if request.client else "unknown",
    ) is not None:
        raise VerificationCodeRateLimited(60)
    service.send_registration_code(email=payload.email)
    return RegistrationCodeResponse()


@router.post(
    "/register",
    operation_id="register_session",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
    responses={401: {"model": ErrorResponse}, 501: {"model": ErrorResponse}},
)
def register_session(
    payload: RegisterSessionRequest,
    _idempotency_key: IdempotencyKey,
    response: Response,
    request: Request,
    service: IdentityServiceDependency,
) -> SessionResponse | JSONResponse:
    try:
        grant = service.register(
            email=payload.email,
            password=payload.password,
            display_name=payload.display_name,
            verification_code=payload.verification_code,
            user_agent=request.headers.get("user-agent"),
            ip_address=request.client.host if request.client else None,
        )
    except InvalidVerificationCode as error:
        # Return instead of re-raising so a failed-attempt decrement commits,
        # while the service still creates no user or session.
        body = ErrorResponse(
            error=ErrorDetail(
                code=ErrorCode.EMAIL_VERIFICATION_INVALID,
                message=str(error),
                trace_id=str(uuid4()),
            )
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content=body.model_dump(mode="json"),
        )
    _set_session_cookie(response, request, grant)
    return _session_response(grant.authenticated)


@router.post(
    "/login",
    operation_id="login_session",
    response_model=SessionResponse,
    responses={
        200: {"headers": REQUEST_ID_RESPONSE},
        401: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        422: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        429: _SESSION_RATE_LIMIT_RESPONSE,
        501: {"model": ErrorResponse},
    },
)
def login_session(
    payload: LoginSessionRequest,
    _idempotency_key: IdempotencyKey,
    response: Response,
    request: Request,
    service: IdentityServiceDependency,
) -> SessionResponse | JSONResponse:
    retry_after = request.app.state.reserve_session_request(
        scope="login", email=payload.email,
        client_key=request.client.host if request.client else "unknown",
    )
    if retry_after is not None:
        body = ErrorResponse(error=ErrorDetail(
            code=ErrorCode.LOGIN_RATE_LIMITED,
            message="登录尝试过于频繁。",
            trace_id=request_id_for(request),
        ))
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content=body.model_dump(mode="json"),
            headers={"Retry-After": str(retry_after)},
        )
    grant = service.login(
        email=payload.email,
        password=payload.password,
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    _set_session_cookie(response, request, grant)
    return _session_response(grant.authenticated)


@router.post(
    "/logout",
    operation_id="logout_session",
    response_model=LogoutSessionResponse,
    responses={
        200: {"headers": REQUEST_ID_RESPONSE},
        401: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        422: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        501: {"model": ErrorResponse},
    },
)
def logout_session(
    _idempotency_key: IdempotencyKey,
    response: Response,
    request: Request,
    service: IdentityServiceDependency,
) -> LogoutSessionResponse:
    settings = request.app.state.settings
    authenticated = service.logout(request.cookies.get(settings.session_cookie_name))
    response.delete_cookie(
        settings.session_cookie_name,
        path="/",
        secure=settings.session_cookie_secure,
        httponly=True,
        samesite=settings.session_cookie_samesite,
    )
    return LogoutSessionResponse(
        session_id=authenticated.session.session_id,
        status=SessionStatus.LOGGED_OUT,
        version=authenticated.session.version,
        allowed_actions=[],
    )


@router.get(
    "",
    operation_id="get_current_session",
    response_model=SessionResponse,
    responses={
        200: {"headers": REQUEST_ID_RESPONSE},
        401: {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE},
        501: {"model": ErrorResponse},
    },
)
def get_current_session(current: CurrentSessionDependency) -> SessionResponse:
    return _session_response(current)


def _session_response(current: AuthenticatedSession) -> SessionResponse:
    return SessionResponse(
        session_id=current.session.session_id,
        status=SessionStatus.ACTIVE,
        version=current.session.version,
        allowed_actions=["logout"],
        user={
            "user_id": current.user.user_id,
            "email": current.user.email,
            "display_name": current.user.display_name,
        },
        expires_at=current.session.expires_at,
    )


def _set_session_cookie(
    response: Response,
    request: Request,
    grant: SessionGrant,
) -> None:
    settings = request.app.state.settings
    response.set_cookie(
        settings.session_cookie_name,
        grant.credential,
        max_age=settings.session_ttl_seconds,
        expires=grant.authenticated.session.expires_at,
        path="/",
        secure=settings.session_cookie_secure,
        httponly=True,
        samesite=settings.session_cookie_samesite,
    )
