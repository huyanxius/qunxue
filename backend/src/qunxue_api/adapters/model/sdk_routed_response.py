"""Bind a routed OpenAI SDK response to the endpoint that produced it."""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from typing import Any, cast

from pydantic_ai import RunContext
from pydantic_ai.messages import ModelMessage, ModelResponse
from pydantic_ai.models import ModelRequestParameters, StreamedResponse
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
from pydantic_ai.settings import ModelSettings

from .metering import MeteredOpenAIChatModel
from .token_usage import UsageSafeOpenAIChatModel


@dataclass(frozen=True, slots=True)
class RoutedSDKCompletion:
    value: object = field(repr=False)
    model: OpenAIChatModel = field(repr=False)
    settings: OpenAIChatModelSettings = field(repr=False)


@dataclass(frozen=True, slots=True)
class _ResponseDecoder:
    model: UsageSafeOpenAIChatModel = field(repr=False)
    settings: OpenAIChatModelSettings = field(repr=False)


@dataclass(frozen=True, slots=True)
class _Invocation:
    owner: OpenAIChatModel = field(repr=False)
    overrides: OpenAIChatModelSettings = field(repr=False)
    selected: _ResponseDecoder | None = field(default=None, repr=False)


_invocation: ContextVar[_Invocation | None] = ContextVar("routed_sdk_invocation", default=None)


class RoutedSDKResponseOpenAIChatModel(MeteredOpenAIChatModel):
    """Keep SDK lifecycle/validation while delegating the selected response decoder."""

    @contextmanager
    def _sdk_response_scope(self, settings: ModelSettings | None):
        token = _invocation.set(
            _Invocation(self, cast(OpenAIChatModelSettings, dict(settings or {})))
        )
        try:
            yield
        finally:
            _invocation.reset(token)

    async def request(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        with self._sdk_response_scope(model_settings):
            return await super().request(messages, model_settings, model_request_parameters)

    @asynccontextmanager
    async def request_stream(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
        run_context: RunContext[Any] | None = None,
    ) -> AsyncGenerator[StreamedResponse]:
        with self._sdk_response_scope(model_settings):
            async with super().request_stream(
                messages, model_settings, model_request_parameters, run_context
            ) as response:
                yield response

    def _runtime_route_settings(
        self,
        prepared_settings: OpenAIChatModelSettings,
    ) -> OpenAIChatModelSettings:
        call = _invocation.get()
        if call is not None and call.owner is self:
            return dict(call.overrides)
        # Direct private _completions_create callers do not enter an SDK scope.
        primary_defaults = self.settings or {}
        return {
            key: value
            for key, value in prepared_settings.items()
            if key not in primary_defaults or primary_defaults[key] != value
        }

    def _bind_route_completion(self, completion: RoutedSDKCompletion) -> None:
        call = _invocation.get()
        model = completion.model
        # Only a usage-safe fallback may decode; primary and direct raw callers keep
        # their existing SDK path. Never retain the raw response in invocation state.
        if (
            call is not None
            and call.owner is self
            and (model is not self and isinstance(model, UsageSafeOpenAIChatModel))
        ):
            decoder = _ResponseDecoder(model, dict(completion.settings))
            _invocation.set(replace(call, selected=decoder))

    def _fallback_response(self) -> _ResponseDecoder | None:
        call = _invocation.get()
        return call.selected if call is not None and call.owner is self else None

    def _process_response(self, response):
        fallback = self._fallback_response()
        if fallback is not None:
            return fallback.model._process_response(response)
        return super()._process_response(response)

    async def _process_streamed_response(
        self,
        response,
        model_request_parameters,
        model_settings=None,
    ):
        fallback = self._fallback_response()
        if fallback is not None:
            return await fallback.model._process_streamed_response(
                response, model_request_parameters, fallback.settings
            )
        return await super()._process_streamed_response(
            response, model_request_parameters, model_settings
        )
