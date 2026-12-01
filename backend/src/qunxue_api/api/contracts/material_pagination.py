"""Opaque navigation for the opt-in task-material list, never a permission credential."""

import base64
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from starlette.datastructures import QueryParams

from qunxue_api.modules.research_materials import MaterialListBoundary

MATERIAL_CURSOR_HEADER = "X-Qunxue-Materials-Cursor"
MATERIAL_PAGINATION_MODE = "keyset-v1"

_CURSOR_MAX_LENGTH = 384
_CURSOR_SYNTAX = re.compile(r"v1\.[A-Za-z0-9_-]+")
_LIMIT_SYNTAX = re.compile(r"(?:[1-9]|[1-9][0-9]|100)")


def _prefix(user_id: UUID, task_id: UUID) -> str:
    # No user ID in cleartext. This is a navigation scope, not a MAC.
    context = f"task-material-list:created-desc-id-desc:v1:{user_id}:{task_id}"
    return hashlib.sha256(context.encode("ascii")).hexdigest()


def _utc_timestamp(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


@dataclass(frozen=True, slots=True)
class MaterialPageRequest:
    limit: int
    after: MaterialListBoundary | None

    def next_cursor(
        self, user_id: UUID, task_id: UUID, boundary: MaterialListBoundary | None
    ) -> str:
        if boundary is None:
            return "end"
        payload = json.dumps(
            [
                _prefix(user_id, task_id),
                _utc_timestamp(boundary.created_at),
                str(boundary.material_id),
                self.limit,
            ],
            separators=(",", ":"),
        ).encode("ascii")
        return "v1." + base64.urlsafe_b64encode(payload).rstrip(b"=").decode("ascii")


def parse_material_page(
    query: QueryParams, *, user_id: UUID, task_id: UUID
) -> MaterialPageRequest | None:
    modes = query.getlist("pagination")
    if MATERIAL_PAGINATION_MODE not in modes:
        # Previously unknown query parameters were ignored, including invalid limits.
        return None
    limits, cursors = query.getlist("limit"), query.getlist("cursor")
    if len(modes) != 1 or len(limits) > 1 or len(cursors) > 1 or "offset" in query:
        raise ValueError("invalid pagination parameters")
    limit = None
    if limits:
        if not _LIMIT_SYNTAX.fullmatch(limits[0]):
            raise ValueError("invalid pagination limit")
        limit = int(limits[0])
    if not cursors:
        return MaterialPageRequest(limit if limit is not None else 100, None)

    token = cursors[0]
    if len(token) > _CURSOR_MAX_LENGTH or not _CURSOR_SYNTAX.fullmatch(token):
        raise ValueError("invalid material cursor")
    encoded = token.removeprefix("v1.")
    try:
        payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        if not isinstance(payload, list) or len(payload) != 4:
            raise ValueError("invalid material cursor")
        scope, timestamp, material_id, token_limit = payload
        if (
            scope != _prefix(user_id, task_id)
            or not isinstance(timestamp, str)
            or not isinstance(material_id, str)
            or type(token_limit) is not int
            or not 1 <= token_limit <= 100
            or (limit is not None and limit != token_limit)
        ):
            raise ValueError("invalid material cursor")
        created_at = datetime.fromisoformat(timestamp)
        if created_at.tzinfo is None:
            raise ValueError("invalid material cursor")
        boundary = MaterialListBoundary(created_at.astimezone(UTC), UUID(material_id))
        page = MaterialPageRequest(token_limit, boundary)
        if page.next_cursor(user_id, task_id, boundary) != token:
            raise ValueError("invalid material cursor")
    except (ValueError, OverflowError) as error:
        raise ValueError("invalid material cursor") from error
    return page
