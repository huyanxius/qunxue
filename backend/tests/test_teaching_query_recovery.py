"""A timed-out GET must not hide the activity that was saved concurrently."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete
from test_research_material_api import _authenticate
from test_shared_knowledge_api import create_library, mutation
from test_teaching_assistant_api import create_activity

from qunxue_api.adapters.sqlite.teaching import SqliteTeachingRepository, TeachingActivityRow
from qunxue_api.application import teaching_assistant
from qunxue_api.modules.teaching_assistant import TeachingError


def _start(client, course, *, shared=False):
    item = create_activity(client, course, shared_with_teacher=shared)
    assert item.status_code == 201
    activity = item.json()
    user = UUID(activity["owner_user_id"])
    scope = client.app.state.teaching_scope
    with scope() as app:
        running, stage = app.start(user, activity["id"], {"version": 1}, "synthetic")
        assert stage == "diagnostic" and running["state"] == "running"
        key = app.repository.get(activity["id"])["run_key"]
    return user, running, key


def _set_clock(mocker, now):
    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz is not None else now.replace(tzinfo=None)

    mocker.setattr(teaching_assistant, "datetime", FrozenDatetime)


def _finish(app, user, activity, key):
    app.finish(
        user,
        activity["id"],
        {
            "stage": "diagnostic",
            "diagnostic_questions": [
                {"id": "q1", "prompt": "哪一条论据最有用？"},
                {"id": "q2", "prompt": "如何复核这次观测？"},
            ],
        },
        "diagnostic",
        expected_key=key,
    )


def _make_interposition(mocker, activity, action):
    original_get = SqliteTeachingRepository.get
    original_save = SqliteTeachingRepository.save
    reading = []
    expiries = []
    acting = False

    def observed_get(repo, activity_id):
        if not acting and str(activity_id) == activity["id"]:
            reading.append(str(activity_id))
        return original_get(repo, activity_id)

    def observed_save(repo, value, expected_version):
        nonlocal acting
        if (
            not acting
            and value["id"] == activity["id"]
            and value["state"] == "failed"
            and value["error_message"] == "执行中断，请重试。"
        ):
            assert not expiries
            expiries.append(expected_version)
            acting = True
            try:
                action()
            finally:
                acting = False
        return original_save(repo, value, expected_version)

    mocker.setattr(SqliteTeachingRepository, "get", observed_get)
    mocker.setattr(SqliteTeachingRepository, "save", observed_save)
    _set_clock(mocker, datetime.fromisoformat(activity["updated_at"]) + timedelta(minutes=11))
    return reading, expiries


@pytest.mark.parametrize("surface", ["detail", "list"])
@pytest.mark.parametrize("current_state", ["ready", "running"])
def test_timeout_reloads_one_committed_state_without_rewriting(
    plain_client, monkeypatch, surface, current_state
):
    _authenticate(plain_client)
    course = create_library(plain_client)
    user, activity, key = _start(plain_client, course)
    unaffected = create_activity(plain_client, course).json()
    version = activity["version"]
    scope = plain_client.app.state.teaching_scope
    detail = f"/api/teaching-activities/{activity['id']}"
    listing = f"/api/shared-knowledge-bases/{course['id']}/teaching-activities"

    def complete_or_checkpoint():
        # A distinct repository session commits the legitimate winning version.
        with scope() as writer:
            if current_state == "ready":
                _finish(writer, user, activity, key)
            else:
                writer.bind_run(user, activity["id"], UUID(int=100), UUID(int=101), key)

    with monkeypatch.context() as m:
        reading, expiries = _make_interposition(m, activity, complete_or_checkpoint)
        response = plain_client.get(detail if surface == "detail" else listing)
        assert expiries == [version]
        assert response.status_code == 200, response.text
        assert len(reading) == 2  # initial read plus one authorized reload
    settled = plain_client.get(detail).json()
    assert settled["state"] == current_state and settled["version"] == version + 1
    if surface == "detail":
        assert response.json() == settled
    else:
        assert {x["id"]: x for x in response.json()["items"]} == {
            activity["id"]: settled,
            unaffected["id"]: unaffected,
        }


@pytest.mark.parametrize("change", ["unshare", "deleted"])
def test_timeout_reload_does_not_return_an_activity_no_longer_visible(
    plain_client, monkeypatch, change
):
    teacher = plain_client
    _authenticate(teacher)
    course = create_library(teacher)
    assert mutation(
        teacher,
        "patch",
        f"/api/shared-knowledge-bases/{course['id']}",
        json={"sharing_enabled": True},
    ).status_code == 200
    with TestClient(teacher.app) as student:
        _authenticate(student)
        assert mutation(
            student,
            "post",
            "/api/shared-knowledge-base-subscriptions",
            json={"share_token": course["share_token"]},
        ).status_code == 200
        user, activity, key = _start(student, course, shared=True)
        detail = f"/api/teaching-activities/{activity['id']}"
        assert teacher.get(detail).status_code == 200  # legitimate original visibility
        scope = teacher.app.state.teaching_scope

        def withdraw():
            if change == "unshare":
                with scope() as writer:
                    _finish(writer, user, activity, key)
                    writer.update(
                        user,
                        activity["id"],
                        {"version": activity["version"] + 1, "shared_with_teacher": False},
                        str(uuid4()),
                    )
            else:
                with teacher.app.state.database.session() as session:
                    changed = session.execute(
                        delete(TeachingActivityRow).where(TeachingActivityRow.id == activity["id"])
                    )
                    assert changed.rowcount == 1

        with monkeypatch.context() as m:
            reading, expiries = _make_interposition(m, activity, withdraw)
            response = teacher.get(detail)
            assert expiries == [activity["version"]]
            assert response.status_code == 404 and len(reading) == 2
        assert response.json() == teacher.get(detail).json()
        assert "items" not in response.json() and "result" not in response.json()


def test_no_race_uses_only_the_original_timeout_and_strict_boundary(plain_client, monkeypatch):
    _authenticate(plain_client)
    course = create_library(plain_client)
    _, activity, _ = _start(plain_client, course)
    current_at = datetime.fromisoformat(activity["updated_at"]).astimezone(UTC)
    detail = f"/api/teaching-activities/{activity['id']}"
    original = SqliteTeachingRepository.save
    writes = []

    def observed_save(repo, value, expected):
        writes.append((expected, value["version"]))
        return original(repo, value, expected)

    with monkeypatch.context() as m:
        m.setattr(SqliteTeachingRepository, "save", observed_save)
        _set_clock(m, current_at + timedelta(minutes=10))
        exact_cutoff = plain_client.get(detail).json()
        assert exact_cutoff["state"] == "running" and not writes
        _set_clock(m, current_at + timedelta(minutes=10, microseconds=1))
        stale = plain_client.get(detail).json()
        assert stale["state"] == "failed" and stale["error_message"] == "执行中断，请重试。"
        assert stale["version"] == activity["version"] + 1
        assert writes == [(activity["version"], stale["version"])]
        assert plain_client.get(detail).json() == stale
        assert len(writes) == 1


@pytest.mark.parametrize("other_failure", ["ordinary-409", "infrastructure"])
def test_timeout_does_not_treat_other_failures_as_version_conflicts(
    plain_client, monkeypatch, other_failure
):
    _authenticate(plain_client)
    course = create_library(plain_client)
    _, activity, _ = _start(plain_client, course)
    detail = f"/api/teaching-activities/{activity['id']}"
    reads = []
    writes = []
    original_get = SqliteTeachingRepository.get

    def observe_get(repo, item_id):
        reads.append(item_id)
        return original_get(repo, item_id)

    def fail_save(repo, payload, expected):
        writes.append(expected)
        if other_failure == "ordinary-409":
            raise TeachingError("保留已有409", 409)
        raise RuntimeError("injected fixture storage failure")

    with monkeypatch.context() as m:
        _set_clock(m, datetime.fromisoformat(activity["updated_at"]) + timedelta(minutes=11))
        m.setattr(SqliteTeachingRepository, "get", observe_get)
        m.setattr(SqliteTeachingRepository, "save", fail_save)
        with TestClient(
            plain_client.app, cookies=dict(plain_client.cookies), raise_server_exceptions=False
        ) as client:
            response = client.get(detail)
    assert len(reads) == len(writes) == 1
    if other_failure == "ordinary-409":
        assert response.status_code == 409
        assert response.json()["error"]["message"] == "保留已有409"
    else:
        assert response.status_code == 500 and response.text == "Internal Server Error"
    assert plain_client.get(detail).json()["state"] == "running"
