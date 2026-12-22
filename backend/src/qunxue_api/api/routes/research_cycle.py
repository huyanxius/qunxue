from uuid import UUID

from fastapi import APIRouter, HTTPException, status

from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.api.contracts.research_cycle import (
    ResearchCycleResponse,
    ResearchCycleVersionListResponse,
)
from qunxue_api.api.dependencies import (
    CurrentSessionDependency,
    OwnedResearchTaskDependency,
    ResearchCycleApplicationDependency,
)
from qunxue_api.modules.research_cycle import ResearchCycleReplayConflict

router = APIRouter(
    tags=["research-cycle"],
    responses={422: {"model": ErrorResponse}},
)


@router.get(
    "/api/research-tasks/{task_id}/research-cycle",
    operation_id="get_research_cycle",
    response_model=ResearchCycleResponse,
)
def get_research_cycle(
    task_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchCycleApplicationDependency,
) -> ResearchCycleResponse:
    try:
        value = application.current(user_id=current.user.user_id, task_id=task_id)
    except ResearchCycleReplayConflict as error:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT) from error
    return ResearchCycleResponse.from_domain(value)


@router.get(
    "/api/research-tasks/{task_id}/research-cycle/versions",
    operation_id="list_research_cycle_versions",
    response_model=ResearchCycleVersionListResponse,
)
def list_research_cycle_versions(
    task_id: UUID,
    _task: OwnedResearchTaskDependency,
    current: CurrentSessionDependency,
    application: ResearchCycleApplicationDependency,
) -> ResearchCycleVersionListResponse:
    return ResearchCycleVersionListResponse(
        task_id=task_id,
        items=[
            ResearchCycleResponse.from_domain(item)
            for item in application.versions(user_id=current.user.user_id, task_id=task_id)
        ],
    )
