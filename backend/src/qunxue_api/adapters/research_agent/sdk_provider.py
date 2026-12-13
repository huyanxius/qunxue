"""Agent-specific SDK routing, metering and endpoint defaults.

The runner owns prompts, tools and the lifetime of its configured HTTP clients.
Only this adapter couples an Agent call to model routes and metered SDK attempts.
"""

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import cast
from uuid import UUID, uuid4

from openai import AsyncOpenAI
from openai.types.shared import ReasoningEffort
from pydantic_ai.exceptions import ModelAPIError, ModelHTTPError
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
from pydantic_ai.providers.openai import OpenAIProvider
from pydantic_ai.settings import merge_model_settings

from qunxue_api.adapters.model import (
    ModelAttemptFailure,
    ModelAttemptResult,
    ModelEndpoint,
    ModelRouteContext,
    ModelRouteExecutor,
    ModelRoutesUnavailable,
)
from qunxue_api.adapters.model.metering import MeteredOpenAIChatModel
from qunxue_api.adapters.model.sdk_compat import (
    completion_usage,
    is_deepseek_flash,
    sdk_attempt_failure,
)
from qunxue_api.adapters.model.sdk_routed_response import (
    RoutedSDKCompletion,
    RoutedSDKResponseOpenAIChatModel,
)
from qunxue_api.modules.agent_conversation import AgentToolContext, current_agent_request_id


class AgentModelRouteError(RuntimeError):
    """Safe, stable failure raised after an Agent model route cannot complete."""

    _MESSAGES = {
        "agent_model_unavailable": (
            "Agent model providers are temporarily unavailable."
        ),
        "agent_model_request_rejected": "Agent model request was rejected.",
    }

    def __init__(self, code: str) -> None:
        if code not in self._MESSAGES:
            code = "agent_model_unavailable"
        self.code = code
        super().__init__(f"{code}: {self._MESSAGES[code]}")

    @classmethod
    def from_attempt(cls, failure: ModelAttemptFailure) -> "AgentModelRouteError":
        code = (
            "agent_model_request_rejected"
            if failure.code == "model_request_rejected"
            else "agent_model_unavailable"
        )
        return cls(code)


@dataclass(frozen=True, slots=True)
class _RouteCorrelation:
    task_id: UUID | None = None
    agent_run_id: UUID | None = None


_agent_route_correlation: ContextVar[_RouteCorrelation | None] = ContextVar(
    "agent_route_correlation",
    default=None,
)


def _uuid_correlation(value: object) -> UUID | None:
    return value if isinstance(value, UUID) else None


@contextmanager
def agent_route_scope(tools: AgentToolContext) -> Iterator[None]:
    """Never let a cancelled or failed turn lend its IDs to the next call."""
    get_context = getattr(tools, "agent_route_context", None)
    raw_context = get_context() if callable(get_context) else None
    context = raw_context if isinstance(raw_context, Mapping) else {}
    correlation = _RouteCorrelation(
        task_id=_uuid_correlation(context.get("task_id")),
        agent_run_id=_uuid_correlation(context.get("agent_run_id")),
    )
    token = _agent_route_correlation.set(correlation)
    try:
        yield
    finally:
        _agent_route_correlation.reset(token)


class AgentChatModel(RoutedSDKResponseOpenAIChatModel):
    """Bridge Pydantic AI serialization onto the shared route executor."""

    def __init__(
        self,
        *args,
        route_executor: ModelRouteExecutor | None,
        fallback_models: Mapping[str, OpenAIChatModel] | None = None,
        settings: OpenAIChatModelSettings | None = None,
        **kwargs,
    ) -> None:
        # Agent folds model.settings into every call before request()/request_stream().
        # Publishing primary-only values here would turn them into overrides on backups.
        # Keep only shared defaults visible to the SDK; explicit call settings still win,
        # even when the caller intentionally supplies the same value as the primary.
        self._primary_settings = settings or {}
        if fallback_models:
            settings = cast(OpenAIChatModelSettings, {
                key: value
                for key, value in self._primary_settings.items()
                if all(
                    model.settings is not None
                    and key in model.settings
                    and model.settings[key] == value
                    for model in fallback_models.values()
                )
            })
        super().__init__(*args, settings=settings, **kwargs)
        self._route_executor = route_executor
        self._endpoint_models = {"primary": self, **(fallback_models or {})}

    async def _completions_create(
        self,
        messages: list[ModelMessage],
        stream: bool,
        model_settings: OpenAIChatModelSettings,
        model_request_parameters: ModelRequestParameters,
    ):
        if self._route_executor is None:
            raise RuntimeError("a shared model route executor is required")
        correlation = _agent_route_correlation.get() or _RouteCorrelation()
        context = ModelRouteContext(
            trace_id=uuid4(),
            request_id=current_agent_request_id() or uuid4(),
            operation="agent_completion",
            task_id=correlation.task_id,
            agent_run_id=correlation.agent_run_id,
            capability="agent_completion",
        )
        runtime_overrides = self._runtime_route_settings(model_settings)

        async def attempt(endpoint: ModelEndpoint) -> ModelAttemptResult[RoutedSDKCompletion]:
            try:
                model = self._endpoint_models[endpoint.endpoint_id]
            except KeyError as error:
                raise RuntimeError(
                    f"no Agent model configured for endpoint {endpoint.endpoint_id}"
                ) from error
            defaults = self._primary_settings if model is self else model.settings
            # The SDK drops unsupported keys and sets User-Agent in place. Neither
            # mutation may reach the next attempt or the caller's override dictionary.
            endpoint_settings = cast(
                OpenAIChatModelSettings,
                dict(merge_model_settings(defaults, runtime_overrides) or {}),
            )
            if "extra_headers" in endpoint_settings:
                endpoint_settings["extra_headers"] = dict(endpoint_settings["extra_headers"])
            try:
                value = await MeteredOpenAIChatModel._completions_create(
                    model,
                    messages,
                    stream,
                    endpoint_settings,
                    model_request_parameters,
                )
            except (ModelHTTPError, ModelAPIError) as error:
                raise sdk_attempt_failure(error) from error
            input_tokens, output_tokens = completion_usage(value)
            return ModelAttemptResult(
                value=RoutedSDKCompletion(value, model, endpoint_settings),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
            )

        try:
            routed = await self._route_executor.execute_async(
                context=context,
                invoke=attempt,
            )
        except ModelAttemptFailure as failure:
            raise AgentModelRouteError.from_attempt(failure) from None
        except ModelRoutesUnavailable:
            raise AgentModelRouteError("agent_model_unavailable") from None
        self._bind_route_completion(routed.value)
        return routed.value.value


@dataclass(frozen=True, slots=True)
class AgentSDKEndpoint:
    """A configured transport, not an additional copy of its API key."""

    model: str
    base_url: str = field(repr=False)
    client: AsyncOpenAI = field(repr=False)


def build_agent_model(
    *,
    primary: AgentSDKEndpoint,
    fallbacks: Mapping[str, AgentSDKEndpoint],
    timeout_seconds: float,
    extra_headers: Mapping[str, str] | None,
    fallback_model_settings: Mapping[str, OpenAIChatModelSettings] | None,
    reasoning_effort: ReasoningEffort | None,
    route_executor: ModelRouteExecutor | None,
    require_billing: bool,
) -> AgentChatModel:
    """Build endpoint defaults independently before applying per-call overrides."""

    def settings_for(endpoint: AgentSDKEndpoint) -> OpenAIChatModelSettings:
        settings: OpenAIChatModelSettings = {
            "timeout": timeout_seconds,
            "max_tokens": 2400,
        }
        if extra_headers:
            settings["extra_headers"] = dict(extra_headers)
        if is_deepseek_flash(base_url=endpoint.base_url, model=endpoint.model):
            settings["extra_body"] = {"thinking": {"type": "enabled"}}
            settings["openai_reasoning_effort"] = "high"
        elif reasoning_effort is not None:
            settings["openai_reasoning_effort"] = reasoning_effort
        return settings

    fallback_models: dict[str, OpenAIChatModel] = {}
    for endpoint_id, endpoint in fallbacks.items():
        settings = merge_model_settings(
            settings_for(endpoint), (fallback_model_settings or {}).get(endpoint_id)
        )
        fallback_models[endpoint_id] = MeteredOpenAIChatModel(
            endpoint.model,
            provider=OpenAIProvider(openai_client=endpoint.client),
            require_billing=require_billing,
            settings=cast(OpenAIChatModelSettings, settings),
        )
    return AgentChatModel(
        primary.model,
        provider=OpenAIProvider(openai_client=primary.client),
        settings=settings_for(primary),
        route_executor=route_executor,
        fallback_models=fallback_models,
        require_billing=require_billing,
    )
