"""OpenAI-compatible SDK interpretation shared by Agent, courses and memory."""

from collections.abc import Mapping, Reversible
from typing import cast
from urllib.parse import urlsplit

from pydantic_ai.exceptions import ModelAPIError, ModelHTTPError

from .routing import ModelAttemptFailure


def is_deepseek_flash(*, base_url: str, model: str) -> bool:
    return urlsplit(base_url).hostname == "api.deepseek.com" and model.lower() in {
        "deepseek-flash", "deepseek-v4-flash",
    }


def _is_transient_unknown_provider(error: ModelHTTPError) -> bool:
    if error.status_code != 400:
        return False
    body = error.body
    message: object | None = None
    if isinstance(body, Mapping):
        message = body.get("message")
        nested_error = body.get("error")
        if message is None and isinstance(nested_error, Mapping):
            message = nested_error.get("message")
    return isinstance(message, str) and "unknown provider for model" in message.lower()


def sdk_attempt_failure(error: ModelHTTPError | ModelAPIError) -> ModelAttemptFailure:
    """Classify once: only an explicitly rejected request must stop failover."""
    if not isinstance(error, ModelHTTPError):
        return ModelAttemptFailure(code="model_unavailable", retryable=True)
    if error.status_code == 429:
        return ModelAttemptFailure(code="model_rate_limited", retryable=True)
    if (
        _is_transient_unknown_provider(error)
        or error.status_code in {401, 402, 403, 404, 408, 409}
        or error.status_code >= 500
    ):
        return ModelAttemptFailure(code="model_unavailable", retryable=True)
    return ModelAttemptFailure(code="model_request_rejected", retryable=False)


def completion_usage(completion: object) -> tuple[int | None, int | None]:
    """Preserve missing counts on the route; a stream may not have reached usage yet."""
    usage = getattr(completion, "usage", None)
    if usage is None:
        return (None, None)
    input_tokens = getattr(usage, "prompt_tokens", None)
    if input_tokens is None:
        input_tokens = getattr(usage, "input_tokens", None)
    output_tokens = getattr(usage, "completion_tokens", None)
    if output_tokens is None:
        output_tokens = getattr(usage, "output_tokens", None)
    return (
        int(input_tokens) if input_tokens is not None else None,
        int(output_tokens) if output_tokens is not None else None,
    )


def result_model(result: object, fallback: str) -> str:
    """Keep the delivered response identity when a route selected a fallback."""
    all_messages = getattr(result, "all_messages", None)
    messages = cast(Reversible[object], all_messages()) if callable(all_messages) else ()
    for message in reversed(messages):
        model = getattr(message, "model_name", None)
        if isinstance(model, str) and model:
            return model
    return fallback


def result_usage(result: object) -> tuple[int, int]:
    """Agent result totals are display values, not the raw billing receipt."""
    raw_usage = getattr(result, "usage", None)
    if raw_usage is None:
        return (0, 0)
    usage = (
        raw_usage
        if hasattr(raw_usage, "input_tokens")
        else raw_usage()
        if callable(raw_usage)
        else None
    )
    if usage is None:
        return (0, 0)
    return (
        max(0, int(getattr(usage, "input_tokens", 0))),
        max(0, int(getattr(usage, "output_tokens", 0))),
    )
