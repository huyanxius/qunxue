"""Combined accepted features, using synthetic accounts and actual parser child."""

from uuid import UUID, uuid4

from test_agent_memory import register
from test_shared_knowledge_api import create_library, mutation


def test_upload_provenance_availability_and_request_tracking_together(plain_client):
    client = plain_client
    user = register(client)
    kb = create_library(client)
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    # Upload goes through the process-bounded parser wired in bootstrap.
    response = mutation(
        client, "post", f"{path}/documents",
        files={"file": ("integrated.txt", "社会资本研究".encode(), "text/plain")},
    )
    assert response.status_code == 201
    doc = response.json()
    assert doc["status"] == "ready" and doc["enabled"] is True
    tags = doc["provenance"]
    assert tags["uploaded_by_user_id"] == user
    request_id = str(uuid4())
    headers = {"Idempotency-Key": str(uuid4()), "X-Request-ID": request_id}
    availability = f"{path}/documents/{doc['id']}/availability"
    response = client.patch(availability, headers=headers, json={"enabled": False})
    assert response.status_code == 200
    returned_id = response.headers["X-Request-ID"]
    assert UUID(returned_id).version == 4 and returned_id != request_id
    assert response.json()["enabled"] is False
    assert response.json()["provenance"] == tags
    assert client.get(f"{path}/documents/{doc['id']}/source").status_code == 404
    response = client.patch(availability, headers=headers, json={"enabled": True})
    assert response.status_code == 200 and response.json()["provenance"] == tags
    source = client.get(f"{path}/documents/{doc['id']}/source")
    assert source.status_code == 200
    assert source.json()["document"]["provenance"] == tags
    assert source.json()["segments"][0]["text"] == "社会资本研究"
