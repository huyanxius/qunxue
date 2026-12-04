from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Form, Header, Query, Request, UploadFile, status
from fastapi.responses import JSONResponse, Response

from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.contracts.material_pagination import MATERIAL_CURSOR_HEADER, parse_material_page
from qunxue_api.api.contracts.research_materials import (
    ResearchMaterialIngestionResponse,
    ResearchMaterialKindInput,
    ResearchMaterialListResponse,
    ResearchMaterialResponse,
    ResearchMaterialSearchResponse,
    ResearchMaterialSegmentResponse,
)
from qunxue_api.api.dependencies import (
    CurrentSessionDependency,
    OwnedResearchTaskDependency,
    ProfessionalMaterialsApplicationDependency,
    ResearchMaterialApplicationDependency,
)
from qunxue_api.api.request_id import request_id_for
from qunxue_api.api.routes.stubs import IdempotencyKey
from qunxue_api.modules.research_materials import (
    MaterialFormat,
    MaterialIdempotencyConflict,
    MaterialKind,
    MaterialNotFound,
    MaterialVersionConflict,
    UnsupportedMaterialFormat,
)
from qunxue_api.modules.research_materials import (
    MaterialParseError as DomainMaterialParseError,
)

router = APIRouter(
    prefix="/api/research-tasks/{task_id}/materials",
    tags=["research-materials"],
    responses={
        401: {"model": ErrorResponse},
        404: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
    },
)

MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
MAX_MEDIA_BYTES = 100 * 1024 * 1024
# Professional-material document imports share the established document cap.
MAX_MATERIAL_BYTES = MAX_DOCUMENT_BYTES


def _upload_limit(*, filename: str, media_type: str | None) -> int:
    """Bound in-memory uploads while allowing ordinary interview recordings."""

    try:
        material_format = MaterialFormat.resolve(
            filename=filename,
            media_type=media_type,
        )
    except UnsupportedMaterialFormat:
        return MAX_DOCUMENT_BYTES
    return MAX_MEDIA_BYTES if material_format.is_media else MAX_DOCUMENT_BYTES


def _parse_byte_range(value: str, *, total: int) -> tuple[int, int]:
    """Resolve one HTTP byte range for native audio/video seeking."""

    if not value.startswith("bytes=") or "," in value:
        raise ValueError("unsupported byte range")
    start_text, separator, end_text = value.removeprefix("bytes=").partition("-")
    if not separator or (not start_text and not end_text):
        raise ValueError("invalid byte range")
    if start_text:
        start = int(start_text)
        end = int(end_text) if end_text else total - 1
    else:
        suffix = int(end_text)
        if suffix <= 0:
            raise ValueError("invalid suffix range")
        start = max(0, total - suffix)
        end = total - 1
    if start < 0 or start >= total or end < start:
        raise ValueError("byte range is outside the material")
    return start, min(end, total - 1)


def _resolve_byte_range(value: str, total: int) -> tuple[int, int] | None:
    try:
        return _parse_byte_range(value, total=total)
    except (TypeError, ValueError):
        return None


def _material_range_response(
    *,
    headers: dict[str, str],
    media_type: str,
    total: int,
    bounds: tuple[int, int] | None,
    content: bytes,
) -> Response:
    if bounds is None:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{total}"})
    start, end = bounds
    return Response(
        content=content,
        status_code=206,
        media_type=media_type,
        headers={**headers, "Content-Range": f"bytes {start}-{end}/{total}"},
    )


_PARSE_ERROR_CODE_MAP: dict[str, ErrorCode] = {
    "unsupported_format": ErrorCode.UNSUPPORTED_MATERIAL_FORMAT,
    "format_mismatch": ErrorCode.UNSUPPORTED_MATERIAL_FORMAT,
    "empty_material": ErrorCode.NO_EXTRACTABLE_TEXT,
    "no_extractable_text": ErrorCode.NO_EXTRACTABLE_TEXT,
    "invalid_encoding": ErrorCode.NO_EXTRACTABLE_TEXT,
    "invalid_docx": ErrorCode.NO_EXTRACTABLE_TEXT,
    "document_too_large": ErrorCode.NO_EXTRACTABLE_TEXT,
    "pdf_text_extraction_failed": ErrorCode.NO_EXTRACTABLE_TEXT,
}


def _public_error_code(code: str | ErrorCode) -> ErrorCode:
    if isinstance(code, ErrorCode):
        return code
    mapped = _PARSE_ERROR_CODE_MAP.get(code)
    if mapped is not None:
        return mapped
    try:
        return ErrorCode(code)
    except ValueError:
        return ErrorCode.VALIDATION_ERROR


def _error(
    request: Request, status_code: int, code: str | ErrorCode, message: str
) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorDetail(
            code=_public_error_code(code),
            message=message,
            trace_id=request_id_for(request),
        )
    )
    return JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))


def _material_response(
    application,
    material,
    *,
    include_segments: bool = False,
    parse_id: UUID | None = None,
):
    parsed = application.get_parse(
        user_id=material.user_id,
        task_id=material.task_id,
        material_id=material.material_id,
        parse_id=parse_id,
    )
    segments = parsed.blocks if parsed is not None else ()
    ingestion_status, job, unavailable_reason = application.ingestion_state(
        user_id=material.user_id,
        task_id=material.task_id,
        material_id=material.material_id,
    )
    return ResearchMaterialResponse.from_domain(
        material,
        segments=segments if include_segments else None,
        parse_id=parsed.parse_id if parsed is not None else None,
        parse_version=parsed.version if parsed is not None else None,
    ).model_copy(
        update={
            "segment_count": len(segments),
            "ingestion_job_id": job.job_id if job else None,
            "ingestion_status": ingestion_status,
            "unavailable_reason": unavailable_reason,
        }
    )


@router.post(
    "",
    operation_id="upload_research_material",
    response_model=ResearchMaterialResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_research_material(
    task_id: UUID,
    request: Request,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    archive: ProfessionalMaterialsApplicationDependency,
    idempotency_key: IdempotencyKey,
    file: Annotated[UploadFile, File()],
    material_kind: Annotated[ResearchMaterialKindInput, Form()] = MaterialKind.OTHER,
    defer_processing: Annotated[bool, Form()] = False,
) -> ResearchMaterialResponse | JSONResponse:
    upload_limit = _upload_limit(filename=file.filename or "", media_type=file.content_type)
    content = await file.read(upload_limit + 1)
    await file.close()
    if len(content) > upload_limit:
        limit_mb = upload_limit // (1024 * 1024)
        return _error(
            request,
            413,
            "research_material_too_large",
            f"单份研究材料不能超过 {limit_mb} MB。",
        )
    if not content:
        return _error(request, 422, ErrorCode.NO_EXTRACTABLE_TEXT, "材料为空，无法解析。")
    try:
        material = application.upload(
            user_id=current.user.user_id,
            task_id=task_id,
            idempotency_key=idempotency_key,
            filename=file.filename or "",
            media_type=file.content_type or "",
            content=content,
            material_kind=material_kind,
            defer_processing=defer_processing,
        )
    except UnsupportedMaterialFormat as error:
        return _error(
            request,
            422,
            error.code,
            "仅支持 PDF、DOCX、TXT、Markdown、MP3、M4A、WAV、MP4 和 WebM。",
        )
    except DomainMaterialParseError as error:
        return _error(request, 422, error.code, str(error).split(": ", 1)[-1])
    except MaterialIdempotencyConflict as error:
        return _error(request, 409, error.code, str(error))
    except MaterialVersionConflict as error:
        # A second request can observe an in-flight parse for the same
        # idempotency key. Keep that normal race explicit and retryable instead
        # of leaking it as an unhandled 500.
        return _error(request, 409, error.code, str(error))
    archive.ensure_profile(
        user_id=current.user.user_id,
        task_id=task_id,
        material_id=material.material_id,
    )
    if defer_processing:
        job = application.get_ingestion(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material.material_id,
        )
        if job is not None:
            request.state.schedule_research_material_ingestion(job.job_id)
    return _material_response(application, material)


@router.get(
    "",
    operation_id="list_research_materials",
    response_model=ResearchMaterialListResponse,
    responses={
        200: {
            "headers": {
                MATERIAL_CURSOR_HEADER: {
                    "description": (
                        "Next opaque cursor or end; absent outside pagination=keyset-v1. "
                        "To start, add pagination=keyset-v1 and optionally limit=1–100 "
                        "(default 100). To continue, keep the mode and pass the returned value "
                        "as cursor unless it is end; the page size is carried in the cursor. "
                        "This is a live list, not a snapshot or credential."
                    ),
                    "schema": {"type": "string"},
                },
            },
        },
    },
)
def list_research_materials(
    task_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    request: Request,
    response: Response,
) -> ResearchMaterialListResponse | JSONResponse:
    user_id = current.user.user_id
    try:
        pagination = parse_material_page(request.query_params, user_id=user_id, task_id=task_id)
    except ValueError:
        return _error(
            request,
            422,
            ErrorCode.VALIDATION_ERROR,
            "Invalid material pagination. Refresh the list.",
        )
    if pagination is None:
        summaries = application.list_summaries(user_id=user_id, task_id=task_id)
    else:
        summaries, boundary = application.list_summary_page(
            user_id=user_id, task_id=task_id, limit=pagination.limit, after=pagination.after
        )
        response.headers[MATERIAL_CURSOR_HEADER] = pagination.next_cursor(
            user_id, task_id, boundary
        )
        response.headers["Cache-Control"] = "private, no-store"
    return ResearchMaterialListResponse(
        task_id=task_id,
        items=[
            ResearchMaterialResponse.from_domain(
                source.material,
                parse_id=source.parse_id,
                parse_version=source.parse_version,
            ).model_copy(
                update={
                    "segment_count": source.segment_count,
                    "ingestion_job_id": (
                        source.ingestion_job.job_id if source.ingestion_job else None
                    ),
                    "ingestion_status": ingestion_status,
                    "unavailable_reason": unavailable_reason,
                }
            )
            for source, ingestion_status, unavailable_reason in summaries
        ],
    )


@router.get(
    "/{material_id}/ingestion",
    operation_id="get_research_material_ingestion",
    response_model=ResearchMaterialIngestionResponse,
)
def get_research_material_ingestion(
    task_id: UUID,
    material_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
) -> ResearchMaterialIngestionResponse:
    material = application.get(
        user_id=current.user.user_id,
        task_id=task_id,
        material_id=material_id,
    )
    ingestion_status, job, unavailable_reason = application.ingestion_state(
        user_id=current.user.user_id,
        task_id=task_id,
        material_id=material_id,
    )
    return ResearchMaterialIngestionResponse.from_state(
        material=material,
        status=ingestion_status,
        job=job,
        unavailable_reason=unavailable_reason,
    )


@router.get(
    "/search",
    operation_id="search_research_materials",
    response_model=ResearchMaterialSearchResponse,
)
def search_research_materials(
    task_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    q: Annotated[str, Query(min_length=1, max_length=500)],
    material_ids: Annotated[list[UUID] | None, Query()] = None,
    material_kind: Annotated[ResearchMaterialKindInput | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ResearchMaterialSearchResponse:
    result = application.search(
        user_id=current.user.user_id,
        task_id=task_id,
        query=q,
        material_ids=tuple(material_ids or ()),
        material_kind=material_kind,
        limit=limit,
        offset=offset,
    )
    return ResearchMaterialSearchResponse.from_domain(task_id, result)


@router.get(
    "/{material_id}/content",
    operation_id="get_research_material_content",
    response_class=Response,
    response_model=None,
)
def get_research_material_content(
    task_id: UUID,
    request: Request,
    material_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    range_header: Annotated[str | None, Header(alias="Range")] = None,
) -> Response | JSONResponse:
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'inline; filename="{material_id}"',
    }
    try:
        if range_header is not None:
            media_range = application.try_read_original_media_range(
                user_id=current.user.user_id,
                task_id=task_id,
                material_id=material_id,
                resolve_range=lambda total: _resolve_byte_range(range_header, total),
            )
            if media_range is not None:
                return _material_range_response(
                    headers=headers,
                    media_type=media_range.media_type,
                    total=media_range.total_bytes,
                    bounds=media_range.bounds,
                    content=media_range.content,
                )
        material, content = application.get_original(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material_id,
        )
    except MaterialNotFound:
        return _error(request, 404, "research_material_not_found", "研究材料不存在或无权访问。")
    if range_header is None:
        return Response(content=content, media_type=material.media_type, headers=headers)
    bounds = _resolve_byte_range(range_header, len(content))
    return _material_range_response(
        headers=headers,
        media_type=material.media_type,
        total=len(content),
        bounds=bounds,
        content=content[bounds[0] : bounds[1] + 1] if bounds is not None else b"",
    )


@router.get(
    "/{material_id}",
    operation_id="get_research_material",
    response_model=ResearchMaterialResponse,
)
def get_research_material(
    task_id: UUID,
    request: Request,
    material_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    parse_id: Annotated[UUID | None, Query()] = None,
) -> ResearchMaterialResponse | JSONResponse:
    try:
        material = application.get(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material_id,
        )
    except MaterialNotFound:
        return _error(request, 404, "research_material_not_found", "研究材料不存在或无权访问。")
    try:
        return _material_response(
            application,
            material,
            include_segments=True,
            parse_id=parse_id,
        )
    except MaterialNotFound:
        return _error(
            request, 404, "research_material_not_found", "原文解析版本不存在或无权访问。"
        )


@router.get(
    "/{material_id}/segments/{segment_id}",
    operation_id="get_research_material_segment",
    response_model=ResearchMaterialSegmentResponse,
)
def get_research_material_segment(
    task_id: UUID,
    request: Request,
    material_id: UUID,
    segment_id: str,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    parse_id: Annotated[UUID | None, Query()] = None,
) -> ResearchMaterialSegmentResponse | JSONResponse:
    try:
        block = application.get_segment(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material_id,
            segment_id=segment_id,
            parse_id=parse_id,
        )
    except MaterialNotFound:
        return _error(request, 404, "research_material_not_found", "原文片段不存在或无权访问。")
    return ResearchMaterialSegmentResponse.from_domain(block)


@router.post(
    "/{material_id}/reparse",
    operation_id="reparse_research_material",
    response_model=ResearchMaterialResponse,
)
def reparse_research_material(
    task_id: UUID,
    request: Request,
    material_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    idempotency_key: IdempotencyKey,
) -> ResearchMaterialResponse | JSONResponse:
    try:
        material = application.reparse(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material_id,
            idempotency_key=idempotency_key,
        )
    except MaterialNotFound:
        return _error(request, 404, "research_material_not_found", "研究材料不存在或无权访问。")
    except DomainMaterialParseError as error:
        return _error(request, 422, error.code, str(error).split(": ", 1)[-1])
    except MaterialVersionConflict as error:
        return _error(request, 409, error.code, str(error))
    except MaterialIdempotencyConflict as error:
        return _error(request, 409, error.code, str(error))
    return _material_response(application, material)


@router.delete(
    "/{material_id}",
    operation_id="delete_research_material",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    response_model=None,
)
def delete_research_material(
    task_id: UUID,
    request: Request,
    material_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchMaterialApplicationDependency,
    idempotency_key: IdempotencyKey,
) -> Response | JSONResponse:
    try:
        application.delete(
            user_id=current.user.user_id,
            task_id=task_id,
            material_id=material_id,
            idempotency_key=idempotency_key,
        )
    except MaterialNotFound:
        return _error(request, 404, "research_material_not_found", "研究材料不存在或无权访问。")
    except MaterialIdempotencyConflict as error:
        return _error(request, 409, error.code, str(error))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
