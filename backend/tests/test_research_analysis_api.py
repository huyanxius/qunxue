from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from qunxue_api.adapters.sqlite.professional_material_repository import (
    SqliteProfessionalMaterialRepository,
)
from qunxue_api.adapters.sqlite.research_analysis_repository import (
    SqliteResearchAnalysisRepository,
)
from qunxue_api.modules.research_analysis import (
    ComparisonFinding,
    ComparisonFindingKind,
    NextResearchStep,
)
from qunxue_api.modules.research_materials import MaterialArchiveProfile, ModelProcessingScope


def _authenticate(client: TestClient, *, email: str | None = None) -> str:
    response = client.post(
        "/api/session/register",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "email": email or f"{uuid4()}@example.com",
            "password": "research-passphrase",
        },
    )
    assert response.status_code == 201
    return response.json()["user"]["user_id"]


def _task(client: TestClient) -> str:
    response = client.post(
        "/api/research-tasks",
        headers={"Idempotency-Key": str(uuid4())},
        json={"entry_type": "direct_input"},
    )
    assert response.status_code == 201
    return response.json()["task_id"]


def _material(
    client: TestClient,
    task_id: str,
    *,
    filename: str = "访谈.txt",
    text: str = "迁移以后，姐姐承担了大部分照护，弟弟主要提供经济支持。",
):
    response = client.post(
        f"/api/research-tasks/{task_id}/materials",
        headers={"Idempotency-Key": str(uuid4())},
        data={"material_kind": "interview_transcript"},
        files={
            "file": (
                filename,
                text.encode(),
                "text/plain",
            )
        },
    )
    assert response.status_code == 201
    material = response.json()
    detail = client.get(f"/api/research-tasks/{task_id}/materials/{material['material_id']}")
    assert detail.status_code == 200
    return material, detail.json()["segments"][0]


def _annotation(
    client: TestClient,
    task_id: str,
    material,
    segment,
    *,
    idempotency_key: str | None = None,
    quote: str = "姐姐承担了大部分照护",
    case_label: str = "家庭 A",
    observed_at: str = "迁移后",
):
    start = segment["text"].index(quote)
    response = client.post(
        f"/api/research-tasks/{task_id}/analysis/annotations",
        headers={"Idempotency-Key": idempotency_key or str(uuid4())},
        json={
            "material_id": material["material_id"],
            "parse_id": segment["parse_id"],
            "segment_id": segment["segment_id"],
            "quote_start": start,
            "quote_end": start + len(quote),
            "annotation_kind": "descriptive",
            "note": "照护责任集中到姐姐",
            "reflection": "需要避免把性别分工当作先验解释。",
            "case_label": case_label,
            "observed_at": observed_at,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()



def test_analysis_snapshot_reads_repeated_anchor_once_and_preserves_rows(
    plain_client: TestClient,
) -> None:
    _authenticate(plain_client)
    task = _task(plain_client)
    material, segment = _material(plain_client, task)
    expected = [
        _annotation(plain_client, task, material, segment, case_label=f"合成家庭 {i}")
        for i in range(3)
    ]
    bind_counts = []

    def count_anchor_read(_conn, _cursor, statement, parameters, _context, _many):
        if statement.lstrip().startswith("WITH requested_analysis_anchors"):
            bind_counts.append(len(parameters))

    engine = plain_client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", count_anchor_read)
    try:
        response = plain_client.get(f"/api/research-tasks/{task}/analysis")
    finally:
        event.remove(engine, "before_cursor_execute", count_anchor_read)
    assert response.status_code == 200
    assert bind_counts == [6]
    assert response.json()["annotations"] == sorted(
        expected, key=lambda item: (item["created_at"], item["annotation_id"])
    )


def test_manual_only_annotation_quote_stays_out_of_model_context(client: TestClient) -> None:
    user_id = UUID(_authenticate(client))
    task = _task(client)
    material, segment = _material(client, task, text="合成访谈。姐姐承担了大部分照护。")
    annotation = _annotation(client, task, material, segment)
    owner = {"user_id": user_id, "task_id": UUID(task)}
    with client.app.state.database.session() as session:
        SqliteProfessionalMaterialRepository(session).save_profile(
            MaterialArchiveProfile.create(
                **owner,
                material_id=UUID(material["material_id"]),
                model_processing_scope=ModelProcessingScope.MANUAL_ONLY,
                now=datetime.now(UTC),
            )
        )

    with client.app.state.research_analysis_application_scope() as application:
        manual = application.list_snapshot(**owner)
        outbound = application.get_for_agent(**owner)

    assert annotation["quote"] in {item.quote for item in manual["annotations"]}
    assert annotation["quote"] not in {item.quote for item in outbound["annotations"]}


def _pending_coding_plan(client: TestClient):
    user_id = UUID(_authenticate(client))
    task = _task(client)
    material, segment = _material(client, task)
    annotation = _annotation(client, task, material, segment)
    owner = {"user_id": user_id, "task_id": UUID(task)}
    scope = client.app.state.research_analysis_application_scope

    with scope() as application:
        code = application.create_user_code(
            **owner,
            idempotency_key="code-for-rollback",
            label="照护分工",
            definition="家庭照护的责任分配。",
            annotation_ids=(UUID(annotation["annotation_id"]),),
            rationale="研究者核对原文。",
        )
        plan = application.propose_coding_plan_from_agent(
            **owner,
            title="待确认的片段编码",
            rationale="给相邻片段归类。",
            items=({
                "material_id": UUID(material["material_id"]),
                "parse_id": UUID(segment["parse_id"]),
                "segment_id": segment["segment_id"],
                "quote_start": 19,
                "quote_end": len(segment["text"]),
                "code_id": code.code_id,
                "confidence": 0.8,
                "rationale": "片段描述家庭分工。",
            },),
            conversation_id=uuid4(),
            agent_run_id=uuid4(),
            agent_turn_id=uuid4(),
            tool_call_id="coding-plan-for-rollback",
        )
    return owner, code, plan


def test_anonymous_coding_plan_decision_leaves_formal_analysis_untouched(
    client: TestClient,
) -> None:
    owner, code, plan = _pending_coding_plan(client)
    path = f"/api/research-tasks/{owner['task_id']}/analysis/coding-plans/{plan.plan_id}/decision"
    with closing(TestClient(client.app)) as anonymous:
        response = anonymous.post(
            path,
            headers={"Idempotency-Key": "anonymous-decision"},
            json={
                "expected_version": plan.version,
                "decisions": [{"item_id": str(plan.items[0].item_id), "decision": "confirmed"}],
            },
        )

    assert response.status_code == 401
    with client.app.state.database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        saved_plan = repository.get_coding_plan(plan.plan_id, **owner)
        assert saved_plan is not None
        assert (saved_plan.status, saved_plan.version) == (plan.status, plan.version)
        assert tuple(item.annotation_id for item in repository.list_annotations(**owner)) == (
            code.annotation_ids
        )


@pytest.mark.parametrize(
    ("write_method", "error_type", "status_code"),
    [("add_code", RuntimeError, 500), ("add_coding_plan", ValueError, 422)],
)
def test_coding_plan_decision_rolls_back_all_writes_after_code_write_failure(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    write_method: str,
    error_type: type[Exception],
    status_code: int,
) -> None:
    owner, code, plan = _pending_coding_plan(client)
    database = client.app.state.database
    with database.session() as session:
        audit_before = SqliteResearchAnalysisRepository(session).list_audit_events(**owner)

    decision_key = "decision-for-rollback"
    item_key = f"coding-plan:{plan.plan_id}:item:{plan.items[0].item_id}"
    path = f"/api/research-tasks/{owner['task_id']}/analysis/coding-plans/{plan.plan_id}/decision"
    request = {
        "headers": {"Idempotency-Key": decision_key},
        "json": {
            "expected_version": plan.version,
            "decisions": [{
                "item_id": str(plan.items[0].item_id),
                "decision": "confirmed",
                "reason": "核对过原文",
            }],
        },
    }
    save = getattr(SqliteResearchAnalysisRepository, write_method)

    def fail_write(repository, value):
        if write_method == "add_coding_plan":
            save(repository, value)
        raise error_type("synthetic analysis write failure")

    with monkeypatch.context() as patch, closing(
        TestClient(client.app, cookies=client.cookies, raise_server_exceptions=False)
    ) as failing_client:
        patch.setattr(SqliteResearchAnalysisRepository, write_method, fail_write)
        response = failing_client.post(path, **request)
    assert response.status_code == status_code, response.text
    if status_code == 422:
        assert response.json()["error"]["message"] == "synthetic analysis write failure"

    with database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        saved_plan = repository.get_coding_plan(plan.plan_id, **owner)
        saved_code = repository.get_code(code.code_id, **owner)
        assert saved_plan is not None and saved_code is not None
        assert (
            len(repository.list_annotations(**owner)),
            saved_plan,
            saved_code,
            repository.get_write(**owner, namespace="api", idempotency_key=decision_key) is None,
            repository.get_write(**owner, namespace="api", idempotency_key=item_key) is None,
            repository.list_audit_events(**owner),
        ) == (1, plan, code, True, True, audit_before)

    with ThreadPoolExecutor(max_workers=2) as pool:
        confirmation = pool.submit(client.post, path, **request)
        retry = pool.submit(client.post, path, **request)
        confirmed, replay = confirmation.result(), retry.result()
    assert confirmed.status_code == replay.status_code == 200
    result = confirmed.json()
    assert result == replay.json()
    assert (result["status"], result["version"]) == ("applied", plan.version + 1)

    with database.session() as session:
        repository = SqliteResearchAnalysisRepository(session)
        saved_code = repository.get_code(code.code_id, **owner)
        assert saved_code is not None
        assert saved_code.version == code.version + 1
        assert saved_code.annotation_ids == (
            *code.annotation_ids, UUID(result["items"][0]["annotation_id"])
        )
        assert len(repository.list_annotations(**owner)) == 2
        assert repository.get_write(**owner, namespace="api", idempotency_key=decision_key)
        assert repository.get_write(**owner, namespace="api", idempotency_key=item_key)
        assert [event.action for event in repository.list_audit_events(**owner)] == [
            "coding_plan.proposed", "coding_item.applied", "coding_plan.decided"
        ]


def test_analysis_api_marks_source_and_keeps_description_reflection_separate(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material, segment = _material(client, task_id)

    annotation = _annotation(client, task_id, material, segment)

    assert annotation["quote"] == "姐姐承担了大部分照护"
    assert annotation["segment_content_hash"]
    assert annotation["locator"]["line_start"] == 1
    assert annotation["note"] == "照护责任集中到姐姐"
    assert annotation["reflection"].startswith("需要避免")


def test_analysis_api_creates_confirmed_user_code_and_memo(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material, segment = _material(client, task_id)
    annotation = _annotation(client, task_id, material, segment)

    code_response = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "label": "照护责任性别化",
            "definition": "照护劳动按性别集中分配。",
            "annotation_ids": [annotation["annotation_id"]],
            "rationale": "研究者核对原文后建立。",
        },
    )
    assert code_response.status_code == 201, code_response.text
    code = code_response.json()
    assert code["status"] == "confirmed"
    assert code["source"] == "user"

    memo_response = client.post(
        f"/api/research-tasks/{task_id}/analysis/memos",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "title": "性别分工并非唯一解释",
            "content": "经济资源差异也可能解释家庭内责任安排。",
            "memo_kind": "analytic",
            "annotation_ids": [annotation["annotation_id"]],
            "code_ids": [code["code_id"]],
        },
    )
    assert memo_response.status_code == 201, memo_response.text
    memo = memo_response.json()
    assert memo["status"] == "confirmed"

    snapshot = client.get(f"/api/research-tasks/{task_id}/analysis")
    assert snapshot.status_code == 200
    assert [item["code_id"] for item in snapshot.json()["codes"]] == [code["code_id"]]
    assert [item["memo_id"] for item in snapshot.json()["memos"]] == [memo["memo_id"]]
    assert snapshot.json()["comparisons"] == []


def test_analysis_api_persistently_replays_writes_and_rejects_key_reuse(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material, segment = _material(client, task_id)
    key = "analysis-write-request-1"

    first = _annotation(
        client,
        task_id,
        material,
        segment,
        idempotency_key=key,
    )
    replay = _annotation(
        client,
        task_id,
        material,
        segment,
        idempotency_key=key,
    )
    assert replay["annotation_id"] == first["annotation_id"]

    conflict = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers={"Idempotency-Key": key},
        json={
            "label": "照护责任性别化",
            "definition": "照护劳动按性别集中分配。",
            "annotation_ids": [first["annotation_id"]],
            "rationale": "研究者核对原文后建立。",
        },
    )
    assert conflict.status_code == 409


def test_analysis_api_requires_explicit_reflection_and_redacts_deleted_quote(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material, segment = _material(client, task_id)
    quote = "姐姐承担了大部分照护"
    start = segment["text"].index(quote)

    missing_reflection = client.post(
        f"/api/research-tasks/{task_id}/analysis/annotations",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "material_id": material["material_id"],
            "parse_id": segment["parse_id"],
            "segment_id": segment["segment_id"],
            "quote_start": start,
            "quote_end": start + len(quote),
            "annotation_kind": "researcher_reflection",
            "note": "受访者描述了姐姐承担照护。",
            "reflection": "   ",
        },
    )
    assert missing_reflection.status_code == 422

    annotation = _annotation(client, task_id, material, segment)
    deleted = client.delete(
        f"/api/research-tasks/{task_id}/materials/{material['material_id']}",
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert deleted.status_code == 204

    snapshot = client.get(f"/api/research-tasks/{task_id}/analysis")
    assert snapshot.status_code == 200
    tombstone = snapshot.json()["annotations"][0]
    assert tombstone["quote"] is None
    assert tombstone["quote_hash"] == annotation["quote_hash"]
    assert tombstone["locator"] == annotation["locator"]
    assert tombstone["source_available"] is False
    assert tombstone["unavailable_reason"] == "source_deleted"


def test_analysis_api_hides_other_users_task_and_has_stable_operation_ids(
    client: TestClient,
) -> None:
    _authenticate(client, email=f"first-{uuid4()}@example.com")
    task_id = _task(client)
    client.post("/api/session/logout", headers={"Idempotency-Key": str(uuid4())})
    _authenticate(client, email=f"second-{uuid4()}@example.com")

    assert client.get(f"/api/research-tasks/{task_id}/analysis").status_code == 404
    paths = client.app.openapi()["paths"]
    assert (
        paths["/api/research-tasks/{task_id}/analysis"]["get"]["operationId"]
        == "get_research_analysis"
    )
    assert (
        paths["/api/research-tasks/{task_id}/analysis/annotations"]["post"]["operationId"]
        == "create_research_analysis_annotation"
    )


def test_case_comparison_api_is_idempotent_reachable_and_uses_cas_decisions(
    client: TestClient,
) -> None:
    user_id = UUID(_authenticate(client))
    task_id = _task(client)
    material_a, segment_a = _material(
        client,
        task_id,
        filename="家庭 A 访谈.txt",
        text="迁移前，母亲和姐姐共同照护，责任分配相对平均。",
    )
    material_b, segment_b = _material(
        client,
        task_id,
        filename="家庭 B 访谈.txt",
        text="迁移后，兄弟共同承担照护，并由邻里网络补位。",
    )
    annotation_a = _annotation(
        client,
        task_id,
        material_a,
        segment_a,
        quote="母亲和姐姐共同照护",
        case_label="家庭 A",
        observed_at="迁移前",
    )
    annotation_b = _annotation(
        client,
        task_id,
        material_b,
        segment_b,
        quote="兄弟共同承担照护",
        case_label="家庭 B",
        observed_at="迁移后",
    )
    payload = {
        "title": "迁移前后两个家庭的照护比较",
        "question": "迁移是否必然强化性别化照护？",
        "case_labels": ["家庭 A", "家庭 B"],
        "time_labels": ["迁移前", "迁移后"],
        "findings": [
            {
                "kind": "support",
                "statement": "家庭 A 的照护仍集中于女性。",
                "annotation_ids": [annotation_a["annotation_id"]],
            },
            {
                "kind": "counterexample",
                "statement": "家庭 B 的兄弟共同承担照护。",
                "annotation_ids": [annotation_b["annotation_id"]],
            },
            {
                "kind": "competing_explanation",
                "statement": "邻里网络可能比迁移本身更能解释责任变化。",
                "annotation_ids": [annotation_b["annotation_id"]],
            },
            {
                "kind": "evidence_gap",
                "statement": "缺少家庭 B 迁移前的连续记录。",
                "annotation_ids": [],
            },
        ],
        "competing_explanations": ["邻里互助网络"],
        "evidence_gaps": ["缺少家庭 B 迁移前的连续记录"],
        "next_steps": [
            {
                "kind": "interview",
                "action": "补访家庭 B 的迁移前照护安排",
                "priority": "high",
            }
        ],
        "theory_implication": "性别分工解释需要与邻里网络解释竞争检验。",
    }
    key = "case-comparison-api-1"

    first = client.post(
        f"/api/research-tasks/{task_id}/analysis/comparisons",
        headers={"Idempotency-Key": key},
        json=payload,
    )
    replay = client.post(
        f"/api/research-tasks/{task_id}/analysis/comparisons",
        headers={"Idempotency-Key": key},
        json=payload,
    )

    assert first.status_code == replay.status_code == 201, first.text
    assert replay.json()["comparison_id"] == first.json()["comparison_id"]
    assert first.json()["status"] == "confirmed"
    conflict = client.post(
        f"/api/research-tasks/{task_id}/analysis/comparisons",
        headers={"Idempotency-Key": key},
        json={**payload, "question": "复用键但改变问题"},
    )
    assert conflict.status_code == 409

    with client.app.state.research_analysis_application_scope() as application:
        candidate = application.propose_comparison_from_agent(
            user_id=user_id,
            task_id=UUID(task_id),
            title="Agent 候选比较",
            question=payload["question"],
            case_labels=tuple(payload["case_labels"]),
            time_labels=tuple(payload["time_labels"]),
            findings=(
                ComparisonFinding(
                    kind=ComparisonFindingKind.SUPPORT,
                    statement="家庭 A 的照护仍集中于女性。",
                    annotation_ids=(UUID(annotation_a["annotation_id"]),),
                ),
                ComparisonFinding(
                    kind=ComparisonFindingKind.COUNTEREXAMPLE,
                    statement="家庭 B 的兄弟共同承担照护。",
                    annotation_ids=(UUID(annotation_b["annotation_id"]),),
                ),
            ),
            competing_explanations=tuple(payload["competing_explanations"]),
            evidence_gaps=tuple(payload["evidence_gaps"]),
            next_steps=(
                NextResearchStep(
                    kind="interview",
                    action="补访家庭 B 的迁移前照护安排",
                    priority="high",
                ),
            ),
            theory_implication=payload["theory_implication"],
            conversation_id=uuid4(),
            agent_run_id=uuid4(),
            agent_turn_id=uuid4(),
            tool_call_id="case-comparison-api-candidate",
        )
    decision = client.post(
        f"/api/research-tasks/{task_id}/analysis/comparisons/{candidate.comparison_id}/decision",
        headers={"Idempotency-Key": "case-comparison-decision-1"},
        json={
            "expected_version": 1,
            "decision": "confirmed",
            "reason": "研究者核对两个案例后确认",
        },
    )
    assert decision.status_code == 200, decision.text
    assert decision.json()["status"] == "confirmed"
    assert decision.json()["tool_call_id"] == "case-comparison-api-candidate"
    stale = client.post(
        f"/api/research-tasks/{task_id}/analysis/comparisons/{candidate.comparison_id}/decision",
        headers={"Idempotency-Key": "case-comparison-decision-2"},
        json={
            "expected_version": 1,
            "decision": "rejected",
            "reason": "重复决定",
        },
    )
    assert stale.status_code == 409
    paths = client.app.openapi()["paths"]
    assert (
        paths["/api/research-tasks/{task_id}/analysis/comparisons"]["post"]["operationId"]
        == "create_research_case_comparison"
    )


def test_qualitative_workspace_api_persists_grounded_codebook_cases_matrix_and_method(
    client: TestClient,
) -> None:
    _authenticate(client)
    task_id = _task(client)
    material_a, segment_a = _material(
        client,
        task_id,
        filename="城市访谈.txt",
        text="单位群里发布了补贴消息，受访者当天就完成了申请。",
    )
    material_b, segment_b = _material(
        client,
        task_id,
        filename="县城访谈.txt",
        text="没有单位渠道，邻居转告后受访者也完成了申请。",
    )
    annotation_a = _annotation(
        client,
        task_id,
        material_a,
        segment_a,
        quote="单位群里发布了补贴消息",
        case_label="城市个案",
    )
    annotation_b = _annotation(
        client,
        task_id,
        material_b,
        segment_b,
        quote="邻居转告后受访者也完成了申请",
        case_label="县城个案",
    )
    code = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "label": "资源信息渠道",
            "definition": "获得制度资源信息的正式或非正式渠道。",
            "annotation_ids": [annotation_a["annotation_id"], annotation_b["annotation_id"]],
            "rationale": "两段原文呈现了不同渠道。",
        },
    ).json()
    memo = client.post(
        f"/api/research-tasks/{task_id}/analysis/memos",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "title": "组织渠道并非必要条件",
            "content": "县城个案构成对单位渠道必要性的反例。",
            "memo_kind": "analytic",
            "annotation_ids": [annotation_b["annotation_id"]],
            "code_ids": [code["code_id"]],
        },
    ).json()

    codebook = client.put(
        f"/api/research-tasks/{task_id}/analysis/workspace/codebook/{code['code_id']}",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_version": None,
            "inclusion_rules": ["明确说出信息或资源进入渠道"],
            "exclusion_rules": ["只描述资源结果，没有渠道过程"],
            "parent_code_id": None,
            "positive_example_annotation_ids": [annotation_a["annotation_id"]],
            "negative_example_annotation_ids": [annotation_b["annotation_id"]],
        },
    )
    assert codebook.status_code == 200, codebook.text
    theme = client.post(
        f"/api/research-tasks/{task_id}/analysis/workspace/themes",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "label": "制度资源的多重入口",
            "central_concept": "正式组织与非正式网络都可能构成资源入口。",
            "code_ids": [code["code_id"]],
            "annotation_ids": [annotation_a["annotation_id"], annotation_b["annotation_id"]],
        },
    )
    assert theme.status_code == 201, theme.text
    assert theme.json()["status"] == "confirmed"
    memo_link = client.post(
        f"/api/research-tasks/{task_id}/analysis/workspace/memo-links",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "memo_id": memo["memo_id"],
            "target_kind": "code",
            "target_ref": code["code_id"],
            "annotation_ids": [annotation_b["annotation_id"]],
        },
    )
    assert memo_link.status_code == 201, memo_link.text
    profile = client.post(
        f"/api/research-tasks/{task_id}/analysis/workspace/cases",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_version": None,
            "case_ref": "opaque-case-county",
            "display_label": "县城个案",
            "attributes": [{"name": "地区", "value": "县城"}],
            "summary": "主要依靠非正式网络取得资源信息。",
            "annotation_ids": [annotation_b["annotation_id"]],
            "memo_ids": [memo["memo_id"]],
        },
    )
    assert profile.status_code == 200, profile.text
    matrix = client.put(
        f"/api/research-tasks/{task_id}/analysis/workspace/matrix-cell",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_version": None,
            "case_profile_id": profile.json()["profile_id"],
            "subject_kind": "theme",
            "subject_id": theme.json()["theme_id"],
            "summary": "该个案反驳了单位渠道是必要条件的解释。",
            "annotation_ids": [annotation_b["annotation_id"]],
            "memo_ids": [memo["memo_id"]],
            "finding_kinds": ["counterexample", "evidence_gap"],
        },
    )
    assert matrix.status_code == 200, matrix.text
    method = client.put(
        f"/api/research-tasks/{task_id}/analysis/workspace/method",
        headers={"Idempotency-Key": str(uuid4())},
        json={"method": "case_study", "expected_version": None},
    )
    assert method.status_code == 200, method.text

    snapshot = client.get(f"/api/research-tasks/{task_id}/analysis")
    assert snapshot.status_code == 200
    workspace = snapshot.json()["workspace"]
    assert workspace["schema_version"] == "qualitative-workspace-v1"
    assert workspace["content_hash"]
    assert workspace["method_preset"]["method"] == "case_study"
    assert workspace["codebook_entries"][0]["code_id"] == code["code_id"]
    assert workspace["formal_themes"][0]["theme_id"] == theme.json()["theme_id"]
    assert workspace["case_profiles"][0]["case_ref"] == "opaque-case-county"
    assert workspace["matrix_cells"][0]["finding_kinds"] == [
        "counterexample",
        "evidence_gap",
    ]
    assert {item["method"] for item in snapshot.json()["method_presets"]} == {
        "thematic_analysis",
        "grounded_theory",
        "ethnography",
        "case_study",
        "narrative_research",
        "discourse_conversation_analysis",
        "literature_review",
    }
