"""Verify real task-scoped anchor reads without changing the model-consent policy."""

from __future__ import annotations

import sqlite3
from collections import Counter
from dataclasses import replace
from datetime import UTC, datetime
from threading import get_ident
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
from test_research_analysis_api import _annotation, _authenticate, _material, _task

from qunxue_api.adapters.model.material_access import (
    model_material_access_scope,
    require_current_model_material_access,
)
from qunxue_api.adapters.sqlite import ResearchTaskRow
from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.adapters.sqlite.research_material_model import (
    ResearchMaterialBlockRow,
    ResearchMaterialParseVersionRow,
    ResearchMaterialRow,
)
from qunxue_api.modules.research_analysis import ComparisonFinding, ComparisonFindingKind
from qunxue_api.modules.research_intake import ProjectLifecycleStatus
from qunxue_api.modules.research_materials import (
    ConsentScope,
    MaterialArchiveProfile,
    MaterialStatus,
    ModelProcessingScope,
)


def _profile(client, owner, material_id, *, consent=ConsentScope.PROJECT_ONLY):
    with client.app.state.database.session() as session:
        repo = SqliteProfessionalMaterialRepository(session)
        profile = repo.get_profile(material_id, **owner) or MaterialArchiveProfile.create(
            material_id=material_id,
            now=datetime.now(UTC),
            model_processing_scope=ModelProcessingScope.EXTERNAL_ALLOWED,
            **owner,
        )
        repo.save_profile(replace(profile, consent_scope=consent))


def _read(client, owner, method):
    counts = Counter()
    bind_counts = []
    request_thread = get_ident()

    def count(_conn, _cursor, statement, parameters, *_rest):
        if get_ident() != request_thread:
            return
        sql = statement.lstrip().lower()
        if sql.startswith("with requested_analysis_anchors"):
            counts["anchor_batch"] += 1
            bind_counts.append(len(parameters))
        elif "from research_material_blocks" in sql:
            counts["anchor_point"] += 1
        assert sql.startswith(("select", "with")), statement

    engine = client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", count)
    try:
        with client.app.state.research_analysis_application_scope() as app:
            result = getattr(app, method)(**owner)
    finally:
        event.remove(engine, "before_cursor_execute", count)
    return result, counts, bind_counts


def _new_owner(client):
    return {"user_id": UUID(_authenticate(client)), "task_id": UUID(_task(client))}


def _material_and_annotation(client, owner, *, case_label="家庭 A", **kwargs):
    material, segment = _material(client, str(owner["task_id"]), **kwargs)
    annotation = _annotation(
        client, str(owner["task_id"]), material, segment, case_label=case_label
    )
    _profile(client, owner, UUID(material["material_id"]))
    return annotation


def _seed_annotations(client, owner, original_id, mutations):
    with client.app.state.database.session() as session:
        repo = SqliteResearchAnalysisRepository(session)
        original = repo.get_annotation(annotation_id=original_id, **owner)
        assert original is not None
        return tuple(
            repo.add_annotation(replace(original, annotation_id=uuid4(), **changes))
            for changes in mutations
        )


def _annotation_ids(snapshot):
    return tuple(item.annotation_id for item in snapshot["annotations"])


def test_agent_source_lookup_batches_one_or_one_hundred_annotations(plain_client):
    owner = _new_owner(plain_client)
    item = _material_and_annotation(plain_client, owner)
    original = UUID(item["annotation_id"])
    snapshot, counts, bindings = _read(plain_client, owner, "get_for_agent")
    assert _annotation_ids(snapshot) == (original,)
    assert counts == {"anchor_batch": 1}
    assert bindings == [6]  # One anchor triple, owner/task, READY status.

    _seed_annotations(
        plain_client,
        owner,
        original,
        ({"note": f"合成笔记 {i}"} for i in range(99)),
    )
    snapshot, counts, bindings = _read(plain_client, owner, "get_for_agent")
    assert len(snapshot["annotations"]) == 100
    assert counts == {"anchor_batch": 1}
    assert bindings == [6]

    with plain_client.app.state.research_analysis_application_scope() as app:
        app.create_user_code(
            **owner,
            idempotency_key="r36-retain-confirmed-evidence-order",
            label="照护分工",
            definition="有锚点的确认编码",
            annotation_ids=_annotation_ids(snapshot),
            rationale="合成证据核对",
        )
    evidence, counts, bindings = _read(plain_client, owner, "confirmed_cycle_evidence")
    assert len(evidence) == 100
    assert counts == {"anchor_batch": 1}
    assert bindings == [6]


def _add_distinct_block_annotations(client, owner, item, *, start, count):
    with client.app.state.database.session() as session:
        row = session.get(ResearchMaterialBlockRow, (item["parse_id"], item["segment_id"]))
        assert row is not None
        originals = {column.name: getattr(row, column.name) for column in row.__table__.columns}
        repo = SqliteResearchAnalysisRepository(session)
        annotation = repo.get_annotation(annotation_id=UUID(item["annotation_id"]), **owner)
        assert annotation is not None
        for i in range(start, start + count):
            segment = f"r36-synthetic-segment-{i}"
            session.add(
                ResearchMaterialBlockRow(**(originals | {"segment_id": segment, "ordinal": i + 10}))
            )
            repo.add_annotation(replace(annotation, annotation_id=uuid4(), segment_id=segment))


def test_distinct_anchors_across_two_materials_and_chunk_boundary(plain_client):
    owner = _new_owner(plain_client)
    first = _material_and_annotation(plain_client, owner)
    second = _material_and_annotation(
        plain_client,
        owner,
        filename="不同材料.txt",
        text="记录。迁移以后，姐姐承担了大部分照护，弟弟主要提供经济支持。",
    )
    assert first["material_id"] != second["material_id"]
    for item in (first, second):
        _add_distinct_block_annotations(plain_client, owner, item, start=0, count=49)

    engine = plain_client.app.state.database.engine

    def force_legacy_variable_limit(connection, *_rest):
        connection.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 999)

    event.listen(engine, "checkout", force_legacy_variable_limit)
    try:
        view, counters, bindings = _read(plain_client, owner, "get_for_agent")
        assert len({(x.material_id, x.parse_id, x.segment_id) for x in view["annotations"]}) == 100
        assert counters == {"anchor_batch": 1}
        assert bindings == [303]

        _add_distinct_block_annotations(plain_client, owner, first, start=49, count=53)
        _add_distinct_block_annotations(plain_client, owner, second, start=49, count=52)
        view, counters, bindings = _read(plain_client, owner, "get_for_agent")
        assert len({(x.material_id, x.parse_id, x.segment_id) for x in view["annotations"]}) == 205
        assert counters == {"anchor_batch": 2}
        assert bindings == [603, 18]
    finally:
        event.remove(engine, "checkout", force_legacy_variable_limit)


def _make_historical_parse(client, owner, annotation):
    with client.app.state.database.session() as session:
        prior = session.get(ResearchMaterialParseVersionRow, annotation["parse_id"])
        material = session.get(ResearchMaterialRow, annotation["material_id"])
        assert prior is not None and material is not None
        assert material.current_parse_id == prior.parse_id
        copies = {column.name: getattr(prior, column.name) for column in prior.__table__.columns}
        next_parse = str(uuid4())
        version = prior.version + 1
        session.add(
            ResearchMaterialParseVersionRow(
                **(copies | {"parse_id": next_parse, "version": version})
            )
        )
        material.current_parse_id = next_parse
        material.current_parse_version = version
        project = session.get(ResearchTaskRow, str(owner["task_id"]))
        assert project is not None
        project.lifecycle_status = ProjectLifecycleStatus.ARCHIVED.value


def _revoke_source(client, material_id):
    with client.app.state.database.session() as session:
        material = session.get(ResearchMaterialRow, str(material_id))
        assert material is not None
        material.status = MaterialStatus.DELETED.value


def test_existing_manual_model_and_archived_source_boundaries_stay_independent(plain_client):
    owner = _new_owner(plain_client)
    first = _material_and_annotation(plain_client, owner)
    second = _material_and_annotation(
        plain_client,
        owner,
        filename="第二份访谈.txt",
        case_label="家庭 B",
        text="报告结尾。迁移以后，姐姐承担了大部分照护，弟弟主要提供经济支持。",
    )
    local_duplicate = UUID(first["annotation_id"])
    other_scope = {"user_id": owner["user_id"], "task_id": UUID(_task(plain_client))}
    foreign_project = _material_and_annotation(plain_client, other_scope)
    owned_cookie = list(plain_client.cookies.items())
    foreign_owner = _new_owner(plain_client)
    foreign_account = _material_and_annotation(plain_client, foreign_owner)
    assert foreign_account["quote"] == foreign_project["quote"] == first["quote"]
    plain_client.cookies.clear()
    plain_client.cookies.update(dict(owned_cookie))

    _make_historical_parse(plain_client, owner, first)
    with plain_client.app.state.database.session() as session:
        first_block = session.get(
            ResearchMaterialBlockRow, (first["parse_id"], first["segment_id"])
        )
        assert first_block is not None

    def misplaced(entry):
        return {
            "material_id": UUID(entry["material_id"]),
            "parse_id": UUID(entry["parse_id"]),
            "segment_id": entry["segment_id"],
        }

    wrong = _seed_annotations(
        plain_client,
        owner,
        local_duplicate,
        (
            {"material_id": UUID(second["material_id"]), "note": "wrong material/parse"},
            {"segment_id": "missing-segment", "note": "wrong segment"},
            {"segment_content_hash": "0" * 64, "note": "wrong hash"},
            {"quote_start": first["quote_start"] + 1, "quote_end": first["quote_end"] + 1},
            dict(misplaced(foreign_project), note="same quote, other project"),
            dict(misplaced(foreign_account), note="same quote, other owner"),
        ),
    )
    ignored = {x.annotation_id for x in wrong}
    good = {local_duplicate, UUID(second["annotation_id"])}
    with plain_client.app.state.research_analysis_application_scope() as app:
        app.create_user_comparison(
            **owner,
            idempotency_key="r36-confirmed-comparison",
            title="两份合成材料比较",
            question="谁承担照护？",
            case_labels=("家庭 A", "家庭 B"),
            findings=(
                ComparisonFinding(
                    kind=ComparisonFindingKind.SUPPORT,
                    statement="两案均有可读证据。",
                    annotation_ids=(UUID(second["annotation_id"]), local_duplicate),
                ),
            ),
            theory_implication="检验可用来源。",
        )
    with model_material_access_scope():
        prior, counts, _ = _read(plain_client, owner, "get_for_agent")
        assert set(_annotation_ids(prior)) == good
        assert len(prior["comparisons"]) == 1
        assert counts == {"anchor_batch": 1}
        evidence, _, _ = _read(plain_client, owner, "confirmed_cycle_evidence")
        assert len(evidence) == 2
        require_current_model_material_access()
        _profile(plain_client, owner, UUID(second["material_id"]), consent=ConsentScope.WITHDRAWN)
        with pytest.raises(ValueError, match="许可已变更"):
            require_current_model_material_access()
    after, counts, _ = _read(plain_client, owner, "get_for_agent")
    assert _annotation_ids(after) == (local_duplicate,)
    assert not after["comparisons"]
    assert counts == {"anchor_batch": 1}
    evidence, _, _ = _read(plain_client, owner, "confirmed_cycle_evidence")
    assert not evidence

    manual = plain_client.get(f"/api/research-tasks/{owner['task_id']}/analysis")
    assert manual.status_code == 200, manual.text
    mapped = {UUID(x["annotation_id"]): x for x in manual.json()["annotations"]}
    assert all(mapped[x]["source_available"] and mapped[x]["quote"] for x in good)
    assert all(not mapped[x]["source_available"] and mapped[x]["quote"] is None for x in ignored)

    _revoke_source(plain_client, first["material_id"])
    empty, counts, _ = _read(plain_client, owner, "get_for_agent")
    assert not empty["annotations"] and not empty["comparisons"]
    assert not counts
