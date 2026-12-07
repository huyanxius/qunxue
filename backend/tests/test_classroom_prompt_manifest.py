"""Prove authored classroom prompts and their private run fingerprints travel together."""

import json
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import AsyncOpenAI
from test_agent_billing import make_agent as make_agent
from test_agent_billing import register
from test_shared_knowledge_api import create_library

from qunxue_api.adapters.research_agent import pydantic_runner
from qunxue_api.adapters.research_agent.prompt_manifest import classroom_prompt_manifest
from qunxue_api.adapters.research_agent.roadshow_runner import RoadshowRunner
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentRunRow
from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.application import teaching_execution
from qunxue_api.modules.agent_conversation import AgentPromptManifest

DIAGNOSTIC = {
    "stage": "diagnostic",
    "diagnostic_questions": [
        {"id": "q1", "prompt": "为什么？"},
        {"id": "q2", "prompt": "何时？"},
    ],
}
PRACTICE = {
    "stage": "practice",
    "practice": {"prompt": "举一个例子。"},
    "difficulties": [{"description": "夹具判断", "evidence": "合成答案"}],
}
FEEDBACK = {"stage": "feedback", "feedback": "合成反馈", "next_steps": ["补充证据"]}


def test_recipe_composition_preserves_unknown_and_fragment_boundaries():
    runner = AgentPromptManifest("0" * 64)
    assert classroom_prompt_manifest(None, ("static",)) is None
    first = classroom_prompt_manifest(runner, ("ab", "c"))
    assert first != runner
    assert first != classroom_prompt_manifest(runner, ("a", "bc"))
    assert first != classroom_prompt_manifest(AgentPromptManifest("1" * 64), ("ab", "c"))


def test_recipe_fragments_exclude_sources_results_revision_and_student_text():
    activity = {
        "kind": "lesson_plan",
        "input": {"objectives": "unbound-objective"},
        "result": {"markdown": "unbound-previous"},
        "revision_instruction": "unbound-revision",
        "selected_text": "unbound-selection",
    }
    source = [{"quote": "unbound-source"}]
    prompt, recipe = teaching_execution._compile_classroom_prompt(activity, source, "complete")
    for marker in (
        "unbound-objective",
        "unbound-previous",
        "unbound-revision",
        "unbound-selection",
        "unbound-source",
    ):
        assert marker in prompt and marker not in "".join(recipe.fragments)
    revised_prompt, revised_recipe = teaching_execution._compile_classroom_prompt(
        activity | {"input": {}, "result": {}, "revision_instruction": "different",
                    "selected_text": "different"},
        [],
        "complete",
    )
    assert revised_prompt != prompt and revised_recipe == recipe


def test_mounted_classroom_records_selected_authored_recipe_before_sdk_dispatch(
    make_agent, monkeypatch,
):
    def reject_network(*_args):
        raise AssertionError("unexpected HTTP outside classroom mock transport")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", reject_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)
    monkeypatch.setattr(RoadshowRunner, "wrap", classmethod(lambda cls, runner: runner))

    app = make_agent()
    requests = []
    run_key = None
    result = None

    def load_run():
        with app.state.database.session() as session:
            return SqliteConversationRepository(session).find_run(
                user_id=UUID(user), idempotency_key=run_key
            )

    def respond(request):
        assert request.url.host == "r12.invalid" and request.url.path == "/v1/chat/completions"
        body = json.loads(request.content)
        assert not body.get("tools") and not body.get("stream")
        row = load_run()
        assert row is not None and row.status == "running"
        manifest = AgentPromptManifest.read(row.request_snapshot)
        assert manifest is not None
        assert row.request_snapshot[AgentPromptManifest.SNAPSHOT_KEY] == {
            "schema": AgentPromptManifest.SCHEMA,
            "sha256": manifest.sha256,
        }
        prompt = [item["content"] for item in body["messages"] if item["role"] == "user"]
        assert prompt == [row.request_snapshot["_execution_prompt"]]
        requests.append((row.run_id, manifest, prompt[0]))
        return httpx.Response(200, json={
            "id": str(uuid4()),
            "created": 1,
            "object": "chat.completion",
            "model": body["model"],
            "choices": [{
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": json.dumps(result, ensure_ascii=False)},
            }],
            "usage": {
                "prompt_tokens": 80,
                "completion_tokens": 20,
                "total_tokens": 100,
                "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
            },
        })

    def model_client(**kwargs):
        return AsyncOpenAI(**kwargs, http_client=httpx.AsyncClient(
            transport=httpx.MockTransport(respond), trust_env=False
        ))

    monkeypatch.setattr(pydantic_runner, "AsyncOpenAI", model_client)

    with TestClient(app) as client:
        user = register(client, "classroom-recipe@example.com")
        kb = create_library(client)

        def mutate(method, path, payload, status, *, key=None):
            response = client.request(
                method, path, json=payload, headers={"Idempotency-Key": key or str(uuid4())},
            )
            assert response.status_code == status, response.text
            assert AgentPromptManifest.SNAPSHOT_KEY not in response.text
            return response.json()

        def create(kind, payload):
            return mutate(
                "POST",
                f"/api/shared-knowledge-bases/{kb['id']}/teaching-activities",
                {"kind": kind, "input": payload},
                201,
            )

        def execute(activity, response):
            nonlocal result, run_key
            result = response
            key = str(uuid4())
            run_key = f"teaching:{activity['id']}:{key}"
            path = f"/api/teaching-activities/{activity['id']}"
            payload = {"version": activity["version"]}
            before = len(requests)
            mutate("POST", path + "/run", payload, 202, key=key)
            completed = client.get(path)
            assert AgentPromptManifest.SNAPSHOT_KEY not in completed.text
            ready = completed.json()
            assert ready["state"] == "ready", ready.get("error_message")
            assert len(requests) == before + 1
            run_id, manifest, _ = requests[-1]
            saved = load_run()
            assert saved.status == "completed" and saved.run_id == run_id
            assert manifest == AgentPromptManifest.read(saved.request_snapshot)
            replayed = mutate("POST", path + "/run", payload, 202, key=key)
            assert replayed == ready
            assert len(requests) == before + 1
            reloaded = load_run()
            assert (reloaded.run_id, reloaded.request_snapshot) == (
                saved.run_id, saved.request_snapshot,
            )
            return ready

        for revised_policy in (False, True):
            task = execute(create("learning_check", {"objectives": "合成课堂重点"}), DIAGNOSTIC)
            path = f"/api/teaching-activities/{task['id']}"
            task = mutate("PATCH", path, {
                "version": task["version"],
                "input": task["input"] | {"diagnostic_answers": [
                    {"question_id": "q1", "answer": "合成答案甲"},
                    {"question_id": "q2", "answer": "合成答案乙"},
                ]},
            }, 200)
            task = execute(task, PRACTICE)
            task = mutate("PATCH", path, {
                "version": task["version"],
                "input": task["input"] | {"practice_answer": "不同练习答案"},
            }, 200)

            with monkeypatch.context() as patch:
                if revised_policy:
                    rules = teaching_execution._LEARNING_INSTRUCTIONS
                    patch.setitem(rules, "feedback", rules["feedback"].replace(
                        "不计算掌握率", "只比较回答，不给量化评分",
                    ))
                execute(task, FEEDBACK)

        lesson = execute(
            create("lesson_plan", {"objectives": "合成备课", "duration_minutes": 45}),
            {"stage": "complete", "markdown": "# 合成教案\n\n讨论 45 分钟。"},
        )
        path = f"/api/teaching-activities/{lesson['id']}"
        lesson = mutate("PATCH", path, {
            "version": lesson["version"], "revision_instruction": "合成整稿要求",
        }, 200)
        lesson = execute(lesson, {
            "stage": "complete", "markdown": "# 合成修改\n\n讨论 45 分钟。",
        })
        lesson = mutate("PATCH", path, {
            "version": lesson["version"],
            "revision_instruction": "合成选区要求",
            "selected_text": "讨论 45 分钟。",
        }, 200)
        lesson = execute(lesson, {"stage": "complete", "markdown": "讨论与练习 45 分钟。"})
        assert lesson["result"]["markdown"] == "# 合成修改\n\n讨论与练习 45 分钟。"

        rubric = [{"id": str(i), "title": f"维度{i}", "max_score": 10} for i in range(3)]
        execute(create("assignment_review", {
            "requirements": "合成要求", "rubric": rubric, "submission_text": "合成作业",
        }), {"stage": "complete", "suggested_scores": [
            {"dimension_id": str(i), "score": None, "rationale": "无引文", "citations": []}
            for i in range(3)
        ]})
        execute(create("learning_check", {"objectives": "换一段学生相关输入"}), DIAGNOSTIC)

        # A pre-feature row remains unknown even now that the scope can compile a recipe.
        run_id, _, prompt = requests[-1]
        with app.state.database.session() as session:
            legacy = session.get(AgentRunRow, str(run_id))
            legacy.request_snapshot = {
                key: value for key, value in legacy.request_snapshot.items()
                if key != AgentPromptManifest.SNAPSHOT_KEY
            }
        _, recipe = teaching_execution._compile_classroom_prompt(
            {"kind": "learning_check", "input": {}}, [], "diagnostic",
        )
        with app.state.disciplinary_agent_scope(teaching=True, classroom_recipe=recipe) as agent:
            replay = agent.run_turn(
                user_id=UUID(user), conversation_id=None, prompt=prompt, idempotency_key=run_key,
            )
        assert replay.replayed and replay.run_id == run_id
        assert AgentPromptManifest.read(load_run().request_snapshot) is None

    assert len(requests) == len({row[0] for row in requests}) == 11
    assert requests[0][1:] == requests[3][1:]
    assert requests[1][1:] == requests[4][1:]
    assert requests[2][1] != requests[5][1]
    assert requests[2][2].replace("不计算掌握率", "只比较回答，不给量化评分") == requests[5][2]
    assert "保留教师既有正文" in requests[7][2]
    assert "仅返回选中部分" in requests[8][2]
    assert len({row[1] for row in requests}) == 8
    assert requests[0][1] == requests[10][1] and requests[0][2] != requests[10][2]



@pytest.mark.parametrize("mode", ["mock", "wrapped", "unknown_direct"])
def test_teaching_does_not_guarantee_a_recipe_for_unproven_runtimes(make_agent, monkeypatch, mode):
    def reject_network(*_args):
        raise AssertionError("unexpected HTTP outside classroom mock transport")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", reject_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)
    if mode == "wrapped":
        monkeypatch.setattr(RoadshowRunner, "wrap", classmethod(
            lambda cls, runner: cls(runner, {"enabled": False}),
        ))
    else:
        monkeypatch.setattr(RoadshowRunner, "wrap", classmethod(lambda cls, runner: runner))
    if mode == "unknown_direct":
        monkeypatch.setattr(
            pydantic_runner.PydanticAIKnowledgeRunner, "initial_prompt_manifest",
            lambda self: None,
        )
    app = make_agent(**(
        {"runtime_mode": "mock", "model_api_key": None} if mode == "mock" else {}
    ))
    requests = []

    def persisted():
        with app.state.database.session() as session:
            return SqliteConversationRepository(session).find_run(
                user_id=UUID(user), idempotency_key=run_key,
            )

    def respond(request):
        body = json.loads(request.content)
        assert request.url.host == "r12.invalid"
        run = persisted()
        assert run is not None and run.status == "running"
        assert AgentPromptManifest.read(run.request_snapshot) is None
        requests.append(body)
        receipt = {"id": str(uuid4()), "created": 1, "model": body["model"]}
        usage = {
            "prompt_tokens": 80, "completion_tokens": 20, "total_tokens": 100,
            "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
        }
        answer = json.dumps(DIAGNOSTIC, ensure_ascii=False)
        if not body.get("stream"):
            return httpx.Response(200, json=dict(
                receipt, object="chat.completion", usage=usage,
                choices=[{
                    "index": 0, "finish_reason": "stop",
                    "message": {"role": "assistant", "content": answer},
                }],
            ))
        data = [
            {"choices": [{
                "index": 0, "finish_reason": None,
                "delta": {"role": "assistant", "content": answer},
            }]},
            {"choices": [{"index": 0, "finish_reason": "stop", "delta": {}}]},
            {"choices": [], "usage": usage},
        ]
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"},
            content="".join(
                "data: " + json.dumps(dict(receipt, object="chat.completion.chunk", **chunk))
                + chr(10) * 2
                for chunk in data
            ) + "data: [DONE]" + chr(10) * 2,
        )

    def model_client(**kwargs):
        return AsyncOpenAI(**kwargs, http_client=httpx.AsyncClient(
            transport=httpx.MockTransport(respond), trust_env=False,
        ))

    monkeypatch.setattr(pydantic_runner, "AsyncOpenAI", model_client)

    with TestClient(app) as client:
        user = register(client, "classroom-unknown@example.com")
        kb = create_library(client)
        created = client.post(
            f"/api/shared-knowledge-bases/{kb['id']}/teaching-activities",
            json={"kind": "learning_check", "input": {"objectives": "合成课例"}},
            headers={"Idempotency-Key": str(uuid4())},
        )
        assert created.status_code == 201, created.text
        activity = created.json()
        key = str(uuid4())
        run_key = f"teaching:{activity['id']}:{key}"
        path = f"/api/teaching-activities/{activity['id']}"
        response = client.post(
            path + "/run", json={"version": activity["version"]},
            headers={"Idempotency-Key": key},
        )
        assert response.status_code == 202, response.text
        run = persisted()
        assert run is not None
        assert AgentPromptManifest.SNAPSHOT_KEY not in run.request_snapshot
        if mode == "mock":
            assert not requests
        else:
            assert client.get(path).json()["state"] == "ready"
            assert len(requests) == 1
