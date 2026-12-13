"""The JSON boundary for request-scoped errors, not model or SSE receipts."""

from fastapi import Request
from fastapi.responses import JSONResponse

from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.request_id import request_id_for


def public_error(
    request: Request,
    status_code: int,
    code: ErrorCode,
    message: str,
) -> JSONResponse:
    """Render an already public message with the same ID as the response header.

    Each domain owns its error mapping and transaction policy. Returning a response
    rather than raising preserves the existing commit/rollback boundary.
    """
    body = ErrorResponse(
        error=ErrorDetail(code=code, message=message, trace_id=request_id_for(request))
    )
    return JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))
