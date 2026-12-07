"""Behavior gate for the request-local native document composition family."""

import ast
import sqlite3
from contextlib import ExitStack, closing
from pathlib import Path
from threading import Event
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select, text
from test_research_analysis_api import _annotation, _authenticate, _material
from test_research_document_agent_tools import framework_section_payloads
from test_research_document_revision_race import _draft_document, _post, _save_body
from test_theory_matching_api import _create_confirmed_task, _start_payload

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_document_model import (
    ResearchDocumentMutationRequestRow,
    ResearchDocumentVersionRow,
)
from qunxue_api.adapters.sqlite.research_document_mutation import (
    ResearchDocumentMutationReceipt,
    SqliteResearchDocumentMutationRepository,
)
from qunxue_api.adapters.sqlite.research_document_proposal import (
    SqliteResearchDocumentProposalRepository,
)
from qunxue_api.adapters.sqlite.research_document_proposal_model import ResearchDocumentProposalRow
from qunxue_api.application.research_documents import ResearchDocumentApplication
from qunxue_api.bootstrap import create_app
from qunxue_api.modules.knowledge_catalog import KnowledgeUsePurpose
from qunxue_api.modules.research_framework import ResearchDocumentProposalSnapshot
from qunxue_api.settings import Settings


def _copy_database(source: Path, destination: Path) -> Database:
    with (
        closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as reader,
        closing(sqlite3.connect(destination)) as writer,
    ):
        reader.backup(writer)
    return Database(f"sqlite:///{destination}")


def _start_client(stack: ExitStack, database: Database, cookies: dict[str, str]) -> TestClient:
    statements: list[tuple[str, str]] = []
    checkouts: list[None] = []
    retention_started = Event()

    def observe(_conn, _cursor, statement, _params, _context, _many) -> None:
        command = statement.lstrip().split()[0].upper()
        if command in {"INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "REPLACE", "ALTER"}:
            statements.append((command, statement))
        if command == "DELETE" and "personal_data_exports" in statement:
            retention_started.set()

    def checkout(_connection, _record, _proxy) -> None:
        checkouts.append(None)

    stack.callback(database.engine.dispose)
    event.listen(database.engine, "checkout", checkout)
    event.listen(database.engine, "before_cursor_execute", observe)
    stack.callback(event.remove, database.engine, "checkout", checkout)
    stack.callback(event.remove, database.engine, "before_cursor_execute", observe)
    app = create_app(
        settings=Settings(
            _env_file=None,
            database_url=str(database.engine.url),
            runtime_mode="mock",
            model_base_url=None,
            model_api_key=None,
            model_name=None,
            model_extra_headers={},
            model_sft_resource_id=None,
        ),
        database=database,
        require_email_verification=False,
    )
    assert not checkouts and not statements
    local = stack.enter_context(TestClient(app, cookies=cookies, raise_server_exceptions=False))
    assert retention_started.wait(timeout=5)
    assert [command for command, _ in statements] == ["DELETE"]
    assert "personal_data_exports" in statements[0][1]
    return local


def _read(local: TestClient, path: str):
    response = local.get(path)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"]
    return response


def _history_and_receipt(
    local: TestClient, document_id: str, key: str
) -> tuple[list[int], list[tuple[str, int]]]:
    database: Database = local.app.state.database
    with database.engine.connect() as connection:
        versions = (
            connection.execute(
                text(
                    "SELECT version FROM research_document_versions "
                    "WHERE document_id=:doc ORDER BY version"
                ),
                {"doc": document_id},
            )
            .scalars()
            .all()
        )
        receipts = (
            connection.execute(
                text(
                    "SELECT status,result_version FROM research_document_mutation_requests "
                    "WHERE idempotency_key=:key"
                ),
                {"key": key},
            )
            .tuples()
            .all()
        )
    return list(versions), list(receipts)


def test_document_composition_keeps_owners_and_rollback_in_the_request_scope(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _authenticate(client)
    initial = _draft_document(client)
    task_id, document_id = initial["task_id"], initial["document_id"]
    material, segment = _material(client, task_id, filename="装配用合成访谈.txt")
    annotation_id = _annotation(client, task_id, material, segment)["annotation_id"]
    code = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "label": "合成照护职责",
            "definition": "记录合成访谈里的照护职责分工。",
            "rationale": "访谈片段已由合成项目所有者核对。",
            "annotation_ids": [annotation_id],
        },
    )
    assert code.status_code == 201, code.text

    source = client.app.state.database.engine.url.database
    assert source
    doc_path = f"/api/research-documents/{document_id}"
    cookies = dict(client.cookies)
    key = "composition-shared-request-key"
    with ExitStack() as stack:
        a = _start_client(stack, _copy_database(Path(source), tmp_path / "a.sqlite"), cookies)
        b = _start_client(stack, _copy_database(Path(source), tmp_path / "b.sqlite"), cookies)
        # Accounts, sessions, task IDs and document IDs all match across both files.
        # A wrong app capture can still return 200, but it cannot pass the content assertions.
        expected = {}
        for label, local in (("甲", a), ("乙", b)):
            assert _read(local, doc_path).json() == initial
            body = _save_body(initial, f"只有{label}应用保存的合成正文。")
            saved = local.patch(doc_path, json=body, headers={"Idempotency-Key": key})
            assert saved.status_code == 200, saved.text
            expected[label] = saved
            assert saved.json()["version"] == 2
            handoff = saved.json()["research_analysis"]
            assert handoff is not None, "production save must pin the accepted analysis"
            assert {item["annotation_id"] for item in handoff["annotations"]} == {annotation_id}
            same_request = local.patch(doc_path, json=body, headers={"Idempotency-Key": key})
            assert same_request.status_code == 200, same_request.text
            assert same_request.content == saved.content

        assert _read(a, doc_path).content == expected["甲"].content
        assert _read(b, doc_path).content == expected["乙"].content
        assert _read(a, doc_path).content != _read(b, doc_path).content

        # Fail after the version and idempotency receipt are visible together in
        # the real write session. No fixture replaces the transaction or its owner.
        before = expected["甲"].json()
        body = _save_body(before, "失败后仅在明确重试时保留的合成正文。")
        retry_key = "composition-request-rollback"
        observed: list[int] = []
        complete = SqliteResearchDocumentMutationRepository.complete

        def fail_after_writes(
            repository: SqliteResearchDocumentMutationRepository,
            *,
            request_id: UUID,
            result_id: UUID,
            result_version: int,
        ) -> ResearchDocumentMutationReceipt:
            receipt = complete(
                repository,
                request_id=request_id,
                result_id=result_id,
                result_version=result_version,
            )
            assert receipt.status == "completed"
            observed.append(
                repository._session.execute(
                    text(
                        "SELECT version FROM research_document_versions "
                        "WHERE document_id=:doc AND version=:version"
                    ),
                    {"doc": document_id, "version": result_version},
                ).scalar_one()
            )
            raise RuntimeError("synthetic fault after document and receipt are written")

        with monkeypatch.context() as fault:
            fault.setattr(SqliteResearchDocumentMutationRepository, "complete", fail_after_writes)
            failed = a.patch(doc_path, json=body, headers={"Idempotency-Key": retry_key})
        assert failed.status_code == 500
        assert observed == [3]
        assert _history_and_receipt(a, document_id, retry_key) == ([1, 2], [])
        assert _read(a, doc_path).content == expected["甲"].content
        assert _read(b, doc_path).content == expected["乙"].content

        retried = a.patch(doc_path, json=body, headers={"Idempotency-Key": retry_key})
        assert retried.status_code == 200, retried.text
        assert retried.content == _read(a, doc_path).content
        assert _history_and_receipt(a, document_id, retry_key) == ([1, 2, 3], [("completed", 3)])
        assert _read(b, doc_path).content == expected["乙"].content


def _confirm_theory_for_proposal(client: TestClient, task: dict, phenomenon: dict) -> str:
    release = client.app.state.knowledge_catalog.current_release(purpose=KnowledgeUsePurpose.MATCH)
    run = _post(
        client,
        f"/api/research-tasks/{task['task_id']}/match-runs",
        _start_payload(task, phenomenon, knowledge_release_id=release.knowledge_release_id),
    )
    candidates = run["candidate_page"]["candidates"]
    primary = next(item["candidate_id"] for item in candidates if item["formal_adoption_eligible"])
    decisions = _post(
        client,
        f"/api/match-runs/{run['match_run_id']}/decisions",
        {
            "expected_match_run_version": run["version"],
            "completion_basis": run["completion_basis"],
            "decisions": [
                {
                    "candidate_id": item["candidate_id"],
                    "candidate_version": item["version"],
                    "action": "adopt" if item["candidate_id"] == primary else "exclude",
                    "reason": "社区互助合成材料仅采用一个主要视角。",
                    "related_source_ids": item["source_ids"],
                    "related_candidate_ids": [],
                }
                for item in candidates
            ],
            "use_assignments": [
                {
                    "candidate_id": primary,
                    "role_code": "primary",
                    "responsibility": "解释社区成员流动如何改变互助关系",
                }
            ],
            "relations": [],
        },
    )
    return _post(
        client,
        f"/api/decision-sets/{decisions['decision_set_id']}/confirm",
        {"expected_decision_set_version": decisions["version"]},
    )["theory_plan_id"]


def _confirm_source_for_proposal(client: TestClient, task_id: str, label: str) -> str:
    material, segment = _material(
        client,
        task_id,
        filename=f"装配验收用合成访谈-{label}.txt",
        text=f"合成访谈{label}：搬迁后邻里照护逐渐依赖固定的互助小组。",
    )
    annotation_id = _annotation(
        client, task_id, material, segment, quote="邻里照护逐渐依赖固定的互助小组"
    )["annotation_id"]
    code = _post(
        client,
        f"/api/research-tasks/{task_id}/analysis/codes",
        {
            "label": f"社区照护分工-{label}",
            "definition": "区分谁承担了长期社区照护。",
            "rationale": "合成项目所有者审阅原文后确认。",
            "annotation_ids": [annotation_id],
        },
        201,
    )
    assert code["status"] == "confirmed"
    return annotation_id


def _handoff_annotations(handoff: dict | None) -> set[str]:
    return {item["annotation_id"] for item in (handoff or {}).get("annotations", [])}


def test_proposal_keeps_the_agent_snapshot_through_user_validation_and_savepoint(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id = UUID(_authenticate(client))
    task, phenomenon = _create_confirmed_task(client, register=False)
    task_id = task["task_id"]
    theory_plan_id = UUID(_confirm_theory_for_proposal(client, task, phenomenon))
    source_a = _confirm_source_for_proposal(client, task_id, "生成前")
    validated: list[set[str]] = []
    validate = ResearchDocumentApplication.validate_proposal

    def record_validation(application: ResearchDocumentApplication, **kwargs) -> dict | None:
        handoff = validate(application, **kwargs)
        validated.append(_handoff_annotations(handoff))
        return handoff

    monkeypatch.setattr(ResearchDocumentApplication, "validate_proposal", record_validation)

    # Exercise the real production Agent scope with the offline model and
    # persist a suggestion, rather than staging a proposal row directly.
    with client.app.state.disciplinary_agent_scope() as application:
        turn = application.run_turn(
            user_id=user_id,
            conversation_id=None,
            prompt="根据已确认的理论方案起草社区互助研究框架",
            idempotency_key="proposal-composition-agent",
            workspace="research",
            task_id=UUID(task_id),
            theory_plan_id=theory_plan_id,
        )
        tools = application._tools_factory()
        tools.enable_research_document_tools()
        tools.bind_agent_context(
            user_id=user_id,
            conversation_id=turn.conversation.conversation_id,
            agent_run_id=turn.run_id,
            task_id=UUID(task_id),
            theory_plan_id=theory_plan_id,
        )
        proposal = tools.propose_document_creation(
            title="合成社区互助框架",
            sections=framework_section_payloads(),
            rationale="基于已确认的理论和当时已确认的材料。",
        )
    assert proposal.get("status") == "pending", proposal

    proposal_id = proposal["proposal_id"]
    database: Database = client.app.state.database
    with database.session() as session:
        row = session.get(ResearchDocumentProposalRow, proposal_id)
        assert row is not None
        assert _handoff_annotations(row.analysis_handoff) == {source_a}

    source_b = _confirm_source_for_proposal(client, task_id, "生成后")
    assert source_b != source_a
    accept_path = f"/api/research-document-proposals/{proposal_id}/accept"
    owner_key = "proposal-composition-owner"
    headers = {"Idempotency-Key": owner_key}
    with closing(TestClient(client.app)) as another_client:
        another_user = _authenticate(another_client)
        assert another_client.post(accept_path, json={}, headers=headers).status_code == 404

    observed: list[tuple[int, str, bool]] = []
    original_save = SqliteResearchDocumentProposalRepository.save

    def reject_after_version_and_decision(
        repository: SqliteResearchDocumentProposalRepository,
        snapshot: ResearchDocumentProposalSnapshot,
    ) -> ResearchDocumentProposalSnapshot:
        saved = original_save(repository, snapshot)
        assert saved.result_document_id is not None
        version = repository._session.get(
            ResearchDocumentVersionRow, (str(saved.result_document_id), 1)
        )
        assert version is not None
        observed.append(
            (version.version, saved.status.value, repository._session.in_nested_transaction())
        )
        # This domain error is converted to a normal HTTP 409 by the route.
        # The savepoint must already have undone these writes by then.
        raise ValueError("合成装配验收：决定写入后拒绝该次提交")

    with monkeypatch.context() as fault:
        fault.setattr(
            SqliteResearchDocumentProposalRepository, "save", reject_after_version_and_decision
        )
        failed = client.post(accept_path, json={}, headers=headers)
    assert failed.status_code == 409, failed.text
    assert observed and observed[0][:2] == (1, "accepted")
    with database.session() as session:
        row = session.get(ResearchDocumentProposalRow, proposal_id)
        assert row is not None and row.status == "pending" and row.result_document_id is None
        assert session.scalar(
            select(ResearchDocumentVersionRow).where(ResearchDocumentVersionRow.task_id == task_id)
        ) is None
        failed_receipt = session.scalar(
            select(ResearchDocumentMutationRequestRow).where(
                ResearchDocumentMutationRequestRow.user_id == str(user_id),
                ResearchDocumentMutationRequestRow.idempotency_key == owner_key,
            )
        )
        assert failed_receipt is not None and failed_receipt.status == "failed"
        assert failed_receipt.result_id is None and failed_receipt.result_version is None
    assert observed == [(1, "accepted", True)]

    accepted = client.post(accept_path, json={}, headers=headers)
    assert accepted.status_code == 200, accepted.text
    draft = accepted.json()["document"]
    assert accepted.json()["proposal"]["status"] == "accepted"
    assert draft["version"] == 1 and draft["status"] == "draft"
    replay = client.post(accept_path, json={}, headers=headers)
    assert replay.status_code == 200 and replay.content == accepted.content
    visible = _read(client, f"/api/research-documents/{draft['document_id']}").json()
    with database.session() as session:
        versions = session.scalars(
            select(ResearchDocumentVersionRow).where(
                ResearchDocumentVersionRow.document_id == draft["document_id"]
            )
        ).all()
        row = session.get(ResearchDocumentProposalRow, proposal_id)
        assert [version.version for version in versions] == [1]
        assert row is not None
        pinned_sources = (
            draft["research_analysis"],
            visible["research_analysis"],
            versions[0].analysis_handoff,
            row.analysis_handoff,
        )
        assert [_handoff_annotations(snapshot) for snapshot in pinned_sources] == [{source_a}] * 4
        receipts = session.scalars(
            select(ResearchDocumentMutationRequestRow).where(
                ResearchDocumentMutationRequestRow.idempotency_key == owner_key
            )
        ).all()
        assert {
            (item.user_id, item.status, item.result_id, item.result_version) for item in receipts
        } == {
            (str(user_id), "completed", proposal_id, 1),
            (another_user, "failed", None, None),
        }
    assert validated == [{source_a}, {source_a, source_b}, {source_a, source_b}]


def test_production_proposal_service_is_constructed_only_by_the_wiring_owner() -> None:
    package_root = Path(__file__).parents[1] / "src" / "qunxue_api"
    owners = []
    constructor = "ResearchDocumentProposalService"
    for path in package_root.rglob("*.py"):
        tree = ast.parse(path.read_text())
        names = {constructor}
        for item in ast.walk(tree):
            if isinstance(item, ast.ImportFrom):
                names.update(
                    alias.asname or alias.name for alias in item.names if alias.name == constructor
                )
        for call in (node for node in ast.walk(tree) if isinstance(node, ast.Call)):
            if (
                isinstance(call.func, ast.Name) and call.func.id in names
            ) or (
                isinstance(call.func, ast.Attribute) and call.func.attr == constructor
            ):
                owners.append((path.relative_to(package_root).as_posix(), call.lineno))

    bootstrap = ast.parse((package_root / "bootstrap.py").read_text())
    owner = next(
        (
            node
            for node in bootstrap.body
            if isinstance(node, ast.FunctionDef)
            and node.name == "_build_research_document_proposal_service"
        ),
        None,
    )
    assert len(owners) == 1, f"proposal construction bypasses validated request wiring: {owners}"
    assert owner is not None and owner.end_lineno is not None
    assert owners[0][0] == "bootstrap.py" and owner.lineno <= owners[0][1] <= owner.end_lineno
