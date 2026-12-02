"""Bounded reuse of graph construction, after reading the current SQLite inputs."""

import json
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from sys import getsizeof
from threading import Lock

from sqlalchemy import Text, literal_column, select
from sqlalchemy.orm import Session

from qunxue_api.adapters.knowledge_relations import (
    StructuralConnection,
    StructuralConnectionInput,
    StructuralNodeInput,
    build_structural_connections,
)
from qunxue_api.adapters.sqlite.knowledge_catalog_model import KnowledgeEntryRevisionRow

type _InputRows = tuple[tuple[str, str, str], ...]

# Keep the same physical SELECT projection as the parsed SQLAlchemy JSON
# column without invoking its result decoder on a hit. This is a static
# SQLite column expression, never constructed from request values.
_RAW_DIRECTORY_PATH = literal_column("knowledge_entry_revisions.directory_path", Text)


@dataclass(frozen=True, slots=True)
class _CachedProjection:
    inputs: _InputRows
    connections: tuple[StructuralConnection, ...]
    weight: int


class KnowledgeGraphProjection:
    """Cache only deterministic work, never database visibility or release metadata."""

    def __init__(self, *, max_releases: int = 2, max_retained_bytes: int = 12 * 1024**2) -> None:
        self._max_releases = max_releases
        self._max_retained_bytes = max_retained_bytes
        self._projections: OrderedDict[str, _CachedProjection] = OrderedDict()
        self._weight = 0
        self._lock = Lock()

    def read(self, session: Session, release_id: str) -> tuple[StructuralConnection, ...]:
        # The regular SQLite JSON column stores text. Read those exact values
        # without decoding unchanged paths; their comparison also detects commits
        # from independent writers that keep the same release ID and digest.
        rows = tuple(
            (knowledge_id, title, path_text)
            for knowledge_id, title, path_text in session.execute(
                select(
                    KnowledgeEntryRevisionRow.knowledge_id,
                    KnowledgeEntryRevisionRow.title,
                    _RAW_DIRECTORY_PATH,
                )
                .where(
                    KnowledgeEntryRevisionRow.knowledge_release_id == release_id,
                    KnowledgeEntryRevisionRow.browse_eligible.is_(True),
                )
                .order_by(KnowledgeEntryRevisionRow.knowledge_id)
            )
        )
        return self._project(release_id, rows)

    def _project(self, release_id: str, rows: _InputRows) -> tuple[StructuralConnection, ...]:
        with self._lock:
            cached = self._projections.get(release_id)
            if cached is not None and cached.inputs == rows:
                self._projections.move_to_end(release_id)
                return cached.connections

        connections = build_structural_connections(
            tuple(
                structural_input_from_path(knowledge_id, title, json.loads(path_text))
                for knowledge_id, title, path_text in rows
            )
        )
        # Budget retained input and output, not temporary work per request or
        # process RSS. Shared strings are counted for each reference.
        weight = _projection_weight(release_id, rows, connections)
        with self._lock:
            previous = self._projections.pop(release_id, None)
            if previous is not None:
                self._weight -= previous.weight
            if not self._max_releases or weight > self._max_retained_bytes:
                return connections
            while (
                len(self._projections) >= self._max_releases
                or self._weight + weight > self._max_retained_bytes
            ):
                _, evicted = self._projections.popitem(last=False)
                self._weight -= evicted.weight
            self._projections[release_id] = _CachedProjection(rows, connections, weight)
            self._weight += weight
        return connections


def structural_input_from_path(
    knowledge_id: str, title: str, path: Sequence[Mapping[str, str]]
) -> StructuralConnectionInput:
    return StructuralConnectionInput(
        knowledge_id=knowledge_id,
        title=title,
        directory_path=tuple(
            StructuralNodeInput(
                node_id=node["node_id"],
                node_type=node["node_type"],
                title=node["title"],
            )
            for node in path
        ),
    )


def _projection_weight(
    release_id: str, rows: _InputRows, connections: tuple[StructuralConnection, ...]
) -> int:
    return (
        getsizeof(release_id)
        + getsizeof(rows)
        + getsizeof(connections)
        + sum(getsizeof(row) + sum(map(getsizeof, row)) for row in rows)
        + sum(
            getsizeof(edge)
            + getsizeof(edge.connection_id)
            + getsizeof(edge.source_node_id)
            + getsizeof(edge.source_node_type)
            + getsizeof(edge.source_title)
            + getsizeof(edge.target_node_id)
            + getsizeof(edge.target_node_type)
            + getsizeof(edge.target_title)
            + getsizeof(edge.connection_type)
            + getsizeof(edge.direction)
            for edge in connections
        )
    )
