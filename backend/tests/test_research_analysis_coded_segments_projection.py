"""Keep a focused coded-segment lookup out of the unrelated analysis bodies."""
from collections import Counter
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
from test_research_analysis_agent_anchor_batch import _profile
from test_research_analysis_api import _annotation, _authenticate, _material, _task

from qunxue_api.adapters.model.material_access import (
    model_material_access_scope,
    require_current_model_material_access,
)
from qunxue_api.adapters.sqlite.research_analysis_model import (
    ResearchComparisonRow,
    ResearchMemoRow,
)
from qunxue_api.adapters.sqlite.research_analysis_repository import SqliteResearchAnalysisRepository
from qunxue_api.modules.research_analysis import (
    AnalysisMemo,
    AnalysisMemoKind,
    CaseComparison,
    ComparisonFinding,
    ComparisonFindingKind,
)
from qunxue_api.modules.research_materials import ConsentScope


def test_coded_search_keeps_a_focused_projection_and_current_permissions(plain_client):
    user_id = UUID(_authenticate(plain_client))
    task_id = UUID(_task(plain_client))
    scope = {"user_id": user_id, "task_id": task_id}
    material, part = _material(plain_client, str(task_id))
    material_id = UUID(material["material_id"])
    _profile(plain_client, scope, material_id)
    mark = _annotation(plain_client, str(task_id), material, part)
    annotation_id = UUID(mark["annotation_id"])
    app = plain_client.app
    with app.state.research_analysis_application_scope() as analysis:
        code = analysis.create_user_code(
            **scope, idempotency_key="confirmed-care-code",
            label="照护分工", definition="可在材料中追溯", annotation_ids=(annotation_id,),
            rationale="研究者已确认。"
        )

    engine = app.state.database.engine
    now = datetime.now(UTC)
    with app.state.database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        repository.add_memo(AnalysisMemo.create_candidate(
            **scope, title="单独读取的备忘", content="未用于编码检索的备忘正文",
            memo_kind=AnalysisMemoKind.ANALYTIC, annotation_ids=(annotation_id,), now=now,
        ))
        repository.add_comparison(CaseComparison.create(
            **scope, title="单独读取的比较", question="未用于编码检索的比较正文",
            case_labels=("合成 A", "合成 B"),
            findings=(ComparisonFinding(
                kind=ComparisonFindingKind.SUPPORT, statement="合成比较",
                annotation_ids=(annotation_id,),
            ),),
            theory_implication="单独读取", now=now,
        ))

    def observed(call):
        counts = Counter()

        def count(_conn, _cursor, statement, _parameters, *_rest):
            sql = " ".join(statement.lower().split())
            assert sql.startswith(("select ", "with ")), statement
            for row in (ResearchMemoRow, ResearchComparisonRow):
                if f"from {row.__tablename__} " in sql:
                    counts[row.__tablename__] += 1
            if sql.startswith("with requested_analysis_anchors"):
                counts["anchor_batch"] += 1

        event.listen(engine, "before_cursor_execute", count)
        try:
            return call(), counts
        finally:
            event.remove(engine, "before_cursor_execute", count)

    with model_material_access_scope():
        with app.state.disciplinary_agent_scope() as agent:
            registry = agent._tools_factory()
            registry.bind_agent_context(
                **scope, conversation_id=uuid4(), agent_run_id=uuid4(), agent_turn_id=uuid4(),
            )
            results, counts = observed(lambda: registry.retrieve_coded_segments(
                code_ids=(str(code.code_id),), material_id=str(material_id),
                query=" 照护 ", limit=1,
            ))
            assert [(item["annotation_id"], item["quote"]) for item in results] == [
                (str(annotation_id), mark["quote"]),
            ]
            assert counts == {"anchor_batch": 1}
            full, counts = observed(registry.get_research_analysis)
            assert len(full["memos"]) == len(full["comparisons"]) == 1
            assert counts == {
                "anchor_batch": 1, ResearchMemoRow.__tablename__: 1,
                ResearchComparisonRow.__tablename__: 1,
            }

        require_current_model_material_access()
        _profile(plain_client, scope, material_id, consent=ConsentScope.WITHDRAWN)
        with pytest.raises(ValueError, match="许可已变更"):
            require_current_model_material_access()

    with app.state.disciplinary_agent_scope() as agent:
        registry = agent._tools_factory()
        registry.bind_agent_context(
            **scope, conversation_id=uuid4(), agent_run_id=uuid4(), agent_turn_id=uuid4(),
        )
        assert registry.retrieve_coded_segments(code_ids=(str(code.code_id),), limit=1) == []

    # The task owner's explicit manual/local view keeps its existing separate policy.
    response = plain_client.get(
        f"/api/research-tasks/{task_id}/analysis/retrieved-segments",
        params={"code_id": str(code.code_id), "limit": 1},
    )
    assert response.status_code == 200
    assert response.json() == results
