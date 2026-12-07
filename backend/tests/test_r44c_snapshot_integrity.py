from copy import deepcopy
from dataclasses import replace
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from test_research_cycle_composition import _method_request
from test_research_cycle_domain import _TASK, _archive_basis, _material, _theory_plan
from test_research_document_completion_evidence import _key

from qunxue_api.adapters.sqlite.research_cycle_model import ResearchCycleSnapshotRow
from qunxue_api.adapters.sqlite.research_cycle_repository import SqliteResearchCycleRepository
from qunxue_api.api.contracts.research_cycle import ResearchCycleResponse
from qunxue_api.modules.research_analysis import (
    ConfirmedComparisonProjection,
    ResearchAnalysisHandoff,
)
from qunxue_api.modules.research_cycle import ResearchCycleService, ResearchCycleSnapshot
from qunxue_api.modules.research_exchange import open_research_project_archive

_CYCLE_HASH = "sha256:86fa6baa0b09533df1fe7ed81be25f58d71ae70a1734e26599f01195504360b8"
_COMPARISON_HASH = "0f489690bf75cf8da5e55a2e49ad52031dfabf8e84fa71b42f0fb9c02795a90e"


def _cycle(*, changed: bool = False) -> ResearchCycleSnapshot:
    theory = _theory_plan()
    if changed:
        candidate = theory.candidates[0]
        judgement = replace(candidate.judgement, evidence_gaps=("补充新的样本。",))
        theory = replace(theory, candidates=(replace(candidate, judgement=judgement),))
    return ResearchCycleService().project(
        analysis=ResearchAnalysisHandoff.create(
            task_id=_TASK, annotations=(), codes=(), memos=(), comparisons=()
        ),
        theory_plan=theory,
        materials=(_material(),),
        archive_basis=_archive_basis(),
    )


@pytest.mark.parametrize("boundary", ("caller", "reader"))
@pytest.mark.parametrize("shape", ("nodes", "citations", "nested-metadata", "relations"))
def test_confirmed_comparison_patch_detaches_every_mutable_layer(
    boundary: str, shape: str
) -> None:
    patch = {
        "nodes": [{
            "id": "gap:中文",
            "citation_ids": ["本来证据"],
            "display": {"groups": [["甲", "乙"]]},
        }],
        "relations": [{"source": "gap:中文", "target": "另一个点"}],
    }
    baseline = deepcopy(patch)
    result = ConfirmedComparisonProjection.create(
        task_id=UUID(int=188), comparisons=(), evidence_items=(), research_map_patch=patch
    )
    change = patch if boundary == "caller" else result.research_map_patch
    if shape == "nodes":
        change["nodes"].clear()
    elif shape == "citations":
        change["nodes"][0]["citation_ids"].append("新增")
    elif shape == "nested-metadata":
        change["nodes"][0]["display"]["groups"][0].reverse()
    else:
        change["relations"][0]["target"] = "改写"

    assert result.research_map_patch == baseline
    assert result.content_hash == _COMPARISON_HASH


def test_cycle_existing_constructor_and_version_replacement_own_their_patch() -> None:
    cycle = _cycle()
    raw = cycle.research_map_patch
    constructed = ResearchCycleSnapshot(
        cycle.schema_version,
        cycle.task_id,
        cycle.version,
        cycle.content_hash,
        cycle.analysis_content_hash,
        cycle.theory_plan_id,
        cycle.theory_plan_version,
        cycle.evidence,
        cycle.gaps,
        cycle.project_facts,
        cycle.reporting_hints,
        research_map_patch=raw,
    )
    response = ResearchCycleResponse.from_domain(constructed)
    raw["nodes"][0]["citation_ids"].append("late-caller")
    response.research_map_patch["nodes"][0]["citation_ids"].append("late-consumer")
    advanced = replace(constructed, version=2)
    assert advanced.version == 2
    assert cycle.research_map_patch["nodes"][0]["citation_ids"] == []
    assert advanced.research_map_patch["nodes"][0]["citation_ids"] == []
    assert advanced.content_hash == cycle.content_hash == _CYCLE_HASH


def test_cycle_sqlite_replay_keeps_the_version_hash_and_rendered_content() -> None:
    engine = create_engine("sqlite:///:memory:")
    try:
        ResearchCycleSnapshotRow.__table__.create(engine)
        first = _cycle()
        original = ResearchCycleResponse.from_domain(first).model_dump(mode="json")
        first.research_map_patch["nodes"][0]["citation_ids"].append("late-before-save")
        with Session(engine) as session:
            stored = SqliteResearchCycleRepository(session).save(first)
            session.commit()
            stored.research_map_patch["nodes"][0]["citation_ids"].append("late-after-save")
        with Session(engine) as session:
            repository = SqliteResearchCycleRepository(session)
            replay = repository.save(_cycle())
            assert ResearchCycleResponse.from_domain(replay).model_dump(mode="json") == original
            changed = repository.save(_cycle(changed=True))
            session.commit()
            assert replay.version == 1
            assert replay.content_hash == _CYCLE_HASH
            assert changed.version == 2
            assert changed.content_hash != _CYCLE_HASH
            assert changed.research_map_patch != replay.research_map_patch
            assert repository.list_versions(first.task_id) == (changed, replay)
    finally:
        engine.dispose()


def test_populated_cycle_keeps_wire_and_native_archive_shape_and_refuses_bad_replay(
    client: TestClient,
) -> None:
    task, method = _method_request(client)
    current = client.get(task + "/research-cycle")
    assert current.status_code == 200, current.text
    cycle = current.json()
    assert cycle["research_map_patch"]["nodes"]
    assert client.get(task + "/research-cycle").content == current.content

    archive = client.post(task + "/exchange/archive", headers=_key("r44c-native-archive"))
    assert archive.status_code == 200, archive.text
    recovery = open_research_project_archive(archive.content)
    assert recovery.valid
    assert recovery.recovery_manifest["extensions"]["research_cycle_versions"] == [cycle]

    # Simulate a historical row with content that diverged under its old digest.
    # The replay must not bless it, rewrite it or silently generate a new version.
    with client.app.state.database.session() as session:
        row = session.scalar(
            select(ResearchCycleSnapshotRow).where(
                ResearchCycleSnapshotRow.task_id == task.rsplit("/", 1)[1]
            )
        )
        assert row is not None
        payload = deepcopy(row.payload)
        payload["research_map_patch"]["nodes"][0]["citation_ids"].append("legacy-drift")
        row.payload = payload
        session.commit()

    replay = client.get(task + "/research-cycle")
    assert replay.status_code == 409, replay.text
    assert replay.json()["error"]["code"] == "validation_error"
    assert "legacy-drift" not in replay.text
    method_response = client.post(
        task + "/method-plans", headers=_key("r44c-conflict"), json=method
    )
    assert method_response.status_code == 409, method_response.text
    assert "legacy-drift" not in method_response.text
    assert client.get(task + "/method-plans/current").json() is None
    versions = client.get(task + "/research-cycle/versions").json()["items"]
    assert len(versions) == 1
    assert versions[0]["version"] == 1 and versions[0]["content_hash"] == cycle["content_hash"]
    assert versions[0]["research_map_patch"] == payload["research_map_patch"]
