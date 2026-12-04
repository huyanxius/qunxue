from dataclasses import replace
from uuid import UUID, uuid4

from test_agent_memory import project, register
from test_private_response_cache import assert_private
from test_research_document_method_plan_export import (
    DOCUMENT_ID,
    _export_application,
    _method_plan,
)
from test_research_document_repository import _document

from qunxue_api.adapters.sqlite.research_document import SqliteResearchDocumentRepository
from qunxue_api.api.dependencies import get_research_document_application


def test_owned_draft_reads_and_rejections_are_not_stored(plain_client):
    client = plain_client
    document_id = uuid4()
    path = f"/api/research-documents/{document_id}"
    proposal_path = f"/api/research-document-proposals/{uuid4()}"
    for url in [path, f"{path}/versions", f"{path}/export", proposal_path]:
        denied = client.get(url)
        assert denied.status_code == 401
        assert_private(denied)

    register(client)
    task_id = project(client)
    # A draft with no theory plan is a supported schema state. Persist a synthetic
    # snapshot directly: this test does not claim to cover document creation.
    snapshot = replace(
        _document(), document_id=document_id, task_id=UUID(task_id),
        theory_plan_id=None, revision_id=uuid4(), title="合成私人草稿",
    )
    with client.app.state.database.session() as session:
        SqliteResearchDocumentRepository(session).add(snapshot)
    for url in [path, f"{path}?version=1", f"{path}/versions",
                f"/api/research-tasks/{task_id}/research-documents", f"{path}/proposals"]:
        response = client.get(url, headers={"Origin": "http://localhost:5173"})
        assert response.status_code == 200, response.text
        assert_private(response)
        assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    body = client.get(path).json()
    assert body["title"] == snapshot.title
    assert body["sections"][0]["content"] == snapshot.sections[0].content
    assert client.get(f"{path}/versions").json()["items"][0] == body
    assert client.get(f"{path}/proposals").json()["items"] == []

    for url, status in [
        ("/api/research-documents/invalid", 422),
        (f"{path}?version=0", 422),
        (f"{path}?version=999", 404),
        (f"{path}/export", 409),
        (proposal_path, 404),
        ("/api/research-document-proposals/invalid", 422),
    ]:
        rejected = client.get(url)
        assert rejected.status_code == status, rejected.text
        assert_private(rejected)
        assert snapshot.sections[0].content not in rejected.text

    client.cookies.clear()
    register(client)
    for url in [path, f"{path}/versions", f"{path}/proposals", f"{path}/export",
                f"/api/research-tasks/{task_id}/research-documents"]:
        denied = client.get(url)
        assert denied.status_code == 404
        assert_private(denied)
        assert snapshot.title not in denied.text
        assert snapshot.sections[0].content not in denied.text


def test_successful_export_keeps_its_package_and_disables_storage(plain_client):
    client = plain_client
    user_id = UUID(register(client))
    # Reuse the synthetic export application: real export assembly and route DTO,
    # but in-memory document/task fixtures, not the full SQLite research workflow.
    application = _export_application(_method_plan())
    application._research_tasks.task = replace(application._research_tasks.task, user_id=user_id)
    expected = application.export_markdown(
        user_id=user_id, document_id=DOCUMENT_ID, version=None,
    )
    client.app.dependency_overrides[get_research_document_application] = lambda: application
    try:
        response = client.get(f"/api/research-documents/{DOCUMENT_ID}/export")
    finally:
        client.app.dependency_overrides.pop(get_research_document_application, None)
    assert response.status_code == 200, response.text
    assert_private(response)
    body = response.json()
    assert body["filename"] == expected.filename
    assert body["media_type"] == "text/markdown"
    assert body["markdown"] == expected.markdown
    assert body["manifest"]["method_plan"]["status"] == "confirmed"
