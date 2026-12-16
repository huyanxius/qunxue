"""Public error contract for the theory-to-document workbench."""

import logging

from fastapi import Request
from fastapi.responses import JSONResponse

from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.request_id import REQUEST_ID_RESPONSE, request_id_for

WORKBENCH_ERROR_RESPONSE = {"model": ErrorResponse, "headers": REQUEST_ID_RESPONSE}
logger = logging.getLogger(__name__)


def workbench_error(
    request: Request,
    status_code: int,
    code: ErrorCode,
    message: str,
) -> JSONResponse:
    request_id = request_id_for(request)
    operation_id = getattr(request.scope.get("route"), "operation_id", None)
    # Keep normal editing conflicts quiet outside diagnostic logging, and never
    # send exception content, URLs, account identifiers or research data to the log.
    logger.debug(
        "Research workbench rejection: operation=%s status=%d code=%s request_id=%s",
        operation_id,
        status_code,
        code.value,
        request_id,
        extra={
            "operation_id": operation_id,
            "status_code": status_code,
            "error_code": code.value,
            "request_id": request_id,
        },
    )
    body = ErrorResponse(error=ErrorDetail(code=code, message=message, trace_id=request_id))
    # Deliberately return instead of raising; request-scoped session and receipt
    # commit/rollback boundaries remain owned by the existing workflow.
    return JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))
