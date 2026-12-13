"""Bind model adapters to the billing operations that sponsor them.

No policy defaults here: only the application's existing operator phases can
produce a model. Schedulers, sessions and independent embeddings stay in bootstrap.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, TypedDict

from qunxue_api.adapters.model import ModelEndpoint, ModelRouteExecutor
from qunxue_api.adapters.model.billing_operations import SqliteBillingOperations

from .course_knowledge import CourseKnowledgeGenerator
from .memory_extractor import PydanticMemoryExtractor
from .memory_overview import PydanticMemoryOverview

type _Phase = Literal["memory_overview", "memory_learning", "course_knowledge"]
type _Binding[T] = tuple[T, SqliteBillingOperations] | tuple[None, None]


@dataclass(frozen=True, slots=True)
class OperatorResources:
    overview: _Binding[PydanticMemoryOverview] = (None, None)
    learning: _Binding[PydanticMemoryExtractor] = (None, None)
    course: _Binding[CourseKnowledgeGenerator] = (None, None)


class _MemoryOptions(TypedDict):
    base_url: str
    api_key: str | None
    model: str
    extra_headers: dict[str, str]
    timeout_seconds: float


def build_operator_resources(
    *,
    endpoints: tuple[ModelEndpoint, ...],
    route_executor: ModelRouteExecutor | None,
    billing: SqliteBillingOperations,
    memory_learning_enabled: bool,
    model_timeout_seconds: float,
) -> OperatorResources:
    if not endpoints or billing.runtime is None:
        return OperatorResources()
    primary = endpoints[0]

    def memory_options() -> _MemoryOptions:
        # Both memory adapters use only the primary endpoint. Course knowledge
        # keeps the complete chain and the application's shared route executor.
        headers = primary.extra_headers
        return {
            "base_url": primary.base_url,
            "api_key": primary.api_key,
            "model": primary.model,
            "extra_headers": headers if isinstance(headers, dict) else dict(headers),
            "timeout_seconds": min(model_timeout_seconds, 45),
        }

    def bind[T](phase: _Phase, factory: Callable[[], T]) -> _Binding[T]:
        if billing.phase_policies.get(phase) != "operator":
            return None, None
        return factory(), billing

    return OperatorResources(
        overview=bind("memory_overview", lambda: PydanticMemoryOverview(**memory_options())),
        learning=(
            bind("memory_learning", lambda: PydanticMemoryExtractor(**memory_options()))
            if memory_learning_enabled else (None, None)
        ),
        course=bind(
            "course_knowledge",
            lambda: CourseKnowledgeGenerator(endpoints, route_executor=route_executor),
        ),
    )
