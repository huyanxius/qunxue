"""Private, account-scoped editing of deployed rehearsal cases."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field, model_validator

from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.api.dependencies import CurrentSessionDependency
from qunxue_api.api.roadshow_settings_files import RoadshowSettingsData, RoadshowSettingsFiles
from qunxue_api.api.routes.stubs import IdempotencyKey

CONFIG_PATH = Path(__file__).resolve().parents[4] / "var" / "roadshow.json"


@asynccontextmanager
async def _roadshow_settings_lifespan(
    app: FastAPI,
) -> AsyncIterator[dict[str, RoadshowSettingsFiles]]:
    # Bind the configured file once for this lifespan, without opening it at startup.
    path: object = getattr(app.state, "roadshow_path", CONFIG_PATH)
    if not isinstance(path, Path):
        raise TypeError("Roadshow settings path must be a Path")
    yield {"roadshow_settings_files": RoadshowSettingsFiles(path)}


def _settings_files(request: Request) -> RoadshowSettingsFiles:
    store: object = request.state.roadshow_settings_files
    if not isinstance(store, RoadshowSettingsFiles):
        raise TypeError("Roadshow settings files must be bound to this lifespan")
    return store


RoadshowSettingsFilesDependency = Annotated[RoadshowSettingsFiles, Depends(_settings_files)]

router = APIRouter(
    prefix="/api/roadshow", tags=["roadshow"], responses={422: {"model": ErrorResponse}},
    lifespan=_roadshow_settings_lifespan,
)


class RoadshowCase(BaseModel):
    title: str = Field(min_length=1, max_length=240)
    keywords: list[str] = Field(min_length=1, max_length=20)
    question: str = Field(min_length=1, max_length=4000)
    options: list[str] = Field(min_length=1, max_length=8)
    steps: list[str] = Field(min_length=1, max_length=12)
    knowledge_queries: list[str] = Field(default_factory=list, max_length=5)
    web_queries: list[str] = Field(default_factory=list, max_length=5)
    answer: str = Field(min_length=1, max_length=200000)

    @model_validator(mode="after")
    def valid_keywords(self):
        if any(not word.strip() for word in self.keywords):
            raise ValueError("触发词不能为空")
        return self


class RoadshowSettings(BaseModel):
    enabled: bool = True
    canvas_enabled: bool = True
    active_case: int = Field(default=0, ge=0)
    chunk_delay: float = Field(default=0.025, ge=0, le=0.5)
    cases: list[RoadshowCase] = Field(min_length=1, max_length=10)

    @model_validator(mode="after")
    def valid_selection(self):
        if self.active_case >= len(self.cases):
            raise ValueError("所选案例不存在")
        return self


def _owned_data(store: RoadshowSettingsFiles, user_id: str) -> RoadshowSettingsData:
    data = store.read_current()
    if data is None or data.get("user_id") != user_id:
        raise HTTPException(404, "Not found")
    return data


@router.get("", response_model=RoadshowSettings, operation_id="get_roadshow_settings")
def get_settings(
    current: CurrentSessionDependency, store: RoadshowSettingsFilesDependency,
) -> RoadshowSettings:
    data = _owned_data(store, str(current.user.user_id))
    store.preserve_original(data)
    return RoadshowSettings.model_validate(data)


@router.put("", response_model=RoadshowSettings, operation_id="save_roadshow_settings")
def save_settings(
    payload: RoadshowSettings, current: CurrentSessionDependency,
    idempotency_key: IdempotencyKey, store: RoadshowSettingsFilesDependency,
) -> RoadshowSettings:
    data = _owned_data(store, str(current.user.user_id))
    store.preserve_original(data)
    store.save({"user_id": data["user_id"], **payload.model_dump()})
    return payload


@router.post("/reset", response_model=RoadshowSettings, operation_id="reset_roadshow_settings")
def reset_settings(
    current: CurrentSessionDependency, idempotency_key: IdempotencyKey,
    store: RoadshowSettingsFilesDependency,
) -> RoadshowSettings:
    data = _owned_data(store, str(current.user.user_id))
    original = store.read_original()
    if original is not None:
        data = original
        store.save(data)
    return RoadshowSettings.model_validate(data)
