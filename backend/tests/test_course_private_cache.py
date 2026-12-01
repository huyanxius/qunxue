from test_agent_memory import register
from test_private_response_cache import assert_private
from test_shared_knowledge_api import mutation


def checked(response, status):
    assert response.status_code == status, response.text
    assert_private(response)
    return response


def test_shared_source_cache_policy_preserves_access_and_revocation(plain_client):
    client = plain_client
    roots = "/api/shared-knowledge-bases"
    subscriptions = "/api/shared-knowledge-base-subscriptions"
    checked(client.get(roots), 401)
    owner_id = register(client)
    owner_cookies = dict(client.cookies)
    kb = checked(mutation(client, "post", roots, json={"name": "合成私人课程"}), 201).json()
    path = f"{roots}/{kb['id']}"
    text = "合成资料：研究者的访谈编码练习。"
    doc = checked(mutation(
        client, "post", f"{path}/documents",
        files={"file": ("synthetic.txt", text.encode(), "text/plain")},
    ), 201).json()
    doc_path = f"{path}/documents/{doc['id']}"
    source_path = f"{doc_path}/source"
    checked(client.get(roots), 200)
    detail = checked(client.get(path), 200).json()
    assert detail["share_token"] == kb["share_token"]
    assert detail["documents"][0]["provenance"]["uploaded_by_user_id"] == owner_id
    source = checked(client.get(source_path), 200).json()
    assert source["segments"][0]["text"] == text
    checked(client.get(f"{roots}/invalid"), 422)
    checked(mutation(client, "post", subscriptions, json={}), 422)
    checked(mutation(client, "patch", path, json={"sharing_enabled": True}), 200)

    client.cookies.clear()
    register(client)
    denied = checked(client.get(source_path), 404)
    assert text not in denied.text and kb["share_token"] not in denied.text
    checked(mutation(client, "post", subscriptions, json={"share_token": kb["share_token"]}), 200)
    reader_cookies = dict(client.cookies)
    detail = checked(client.get(path, headers={"Origin": "http://localhost:5173"}), 200)
    assert detail.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    assert detail.json()["viewer_access"] == "reader"
    assert not detail.json().get("share_token")
    assert "provenance" not in detail.json()["documents"][0]
    source = checked(client.get(source_path), 200).json()
    assert source["segments"][0]["text"] == text
    assert "provenance" not in source["document"]
    assert owner_id not in detail.text
    checked(mutation(client, "patch", path, json={"name": "不允许的更名"}), 403)
    checked(client.get(f"{doc_path}/availability-events"), 403)

    def switch(cookies):
        client.cookies.clear()
        client.cookies.update(cookies)

    switch(owner_cookies)
    checked(mutation(client, "patch", path, json={"sharing_enabled": False}), 200)
    switch(reader_cookies)
    checked(client.get(source_path), 404)
    unavailable = checked(client.get(roots), 200).json()["items"][0]
    assert unavailable["viewer_access"] == "unavailable" and not unavailable.get("documents")

    switch(owner_cookies)
    checked(mutation(client, "patch", path, json={"sharing_enabled": True}), 200)
    checked(mutation(client, "patch", f"{doc_path}/availability", json={"enabled": False}), 200)
    checked(client.get(f"{doc_path}/availability-events"), 200)
    switch(reader_cookies)
    checked(client.get(source_path), 404)
    assert checked(client.get(path), 200).json()["documents"] == []
    switch(owner_cookies)
    checked(mutation(client, "patch", f"{doc_path}/availability", json={"enabled": True}), 200)
    switch(reader_cookies)
    checked(client.get(source_path), 200)
    left = checked(mutation(client, "delete", f"{subscriptions}/{kb['id']}"), 204)
    assert left.content == b""
    checked(client.get(source_path), 404)


def test_course_profile_responses_are_private_and_user_scoped(plain_client):
    client = plain_client
    path = "/api/course-profile"
    checked(client.get(path), 401)
    register(client)
    assert checked(client.get(path), 200).json()["role"] is None
    updated = checked(mutation(
        client, "patch", path, json={"role": "teacher", "guide_dismissed": True},
    ), 200)
    assert updated.json() == {"role": "teacher", "guide_dismissed": True}
    invalid = checked(mutation(client, "patch", path, json={"role": "admin"}), 422)
    assert "share_token" not in invalid.text
    client.cookies.clear()
    register(client)
    assert checked(client.get(path), 200).json()["role"] is None
