import json
import threading
import time
from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass, replace
from inspect import Parameter, signature
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from qunxue_api.modules.agent_conversation import (
    AgentCitation,
    AgentEvidence,
    AgentInterrupted,
    AgentPromptManifest,
    AgentResearchEvent,
    AgentRunResult,
    AgentRuntimeIdentity,
    AgentToolContext,
    AgentToolEvent,
    AgentTurn,
    Conversation,
    ConversationNotFound,
    ConversationService,
    ConversationTaskBindingConflict,
    IdempotentTurn,
    ResearchMaterialCitationUnavailable,
    RunAlreadyActive,
    SubjectAgentRunner,
    user_question_without_discussion_excerpt,
)
from qunxue_api.modules.billing import (
    BillingFailure,
    BillingOperations,
    CreditsDepleted,
    CreditService,
    is_credit_shortage,
)


@dataclass(frozen=True, slots=True)
class AgentTurnExecution:
    conversation: Conversation
    run_id: UUID
    result: AgentRunResult
    turn: AgentTurn | None
    replayed: bool
    tool_summary: tuple[dict[str, object], ...] = ()
    pending_research: dict[str, object] | None = None


class DisciplinaryAgentApplication:
    """Coordinates persistence, release pinning, tools, and the runtime adapter."""

    def __init__(
        self,
        *,
        conversations: ConversationService,
        runner: SubjectAgentRunner,
        tools_factory: Callable[[], AgentToolContext],
        credits: CreditService | None = None,
        billing: BillingOperations | None = None,
        rollback: Callable[[], None] | None = None,
        atomic: Callable[[], AbstractContextManager[object]] | None = None,
        ensure_research_draft: Callable[..., UUID] | None = None,
        bind_research_draft: Callable[..., UUID] | None = None,
        memory_tools_factory: Callable[..., object] | None = None,
        shared_references=None,
        teaching: bool = False,
        initial_prompt_manifest: Callable[[], AgentPromptManifest | None] | None = None,
    ) -> None:
        self._conversations = conversations
        self._runner = runner
        self._tools_factory = tools_factory
        self._credits = credits
        self._billing = billing
        self._rollback = rollback
        self._atomic = atomic or nullcontext
        self._ensure_research_draft = ensure_research_draft
        self._bind_research_draft = bind_research_draft
        self._memory_tools_factory = memory_tools_factory
        self._shared_references = shared_references
        self._teaching = teaching
        self._initial_prompt_manifest = initial_prompt_manifest

    def list_conversations(self, *, user_id: UUID):
        return self._conversations.list_conversations(user_id=user_id)

    def get_conversation(self, *, user_id: UUID, conversation_id: UUID) -> Conversation:
        expired = self._conversations.recover_expired_runs(
            user_id=user_id,
            conversation_id=conversation_id,
        )
        for run in expired:
            if self._credits is not None:
                self._credits.release(user_id=user_id, run_id=run.run_id)
        if expired:
            self._conversations.commit()
            if self._billing is not None:
                for run in expired:
                    self._billing.close(
                        run_id=run.run_id, outcome="error", lease_token=run.lease_token
                    )
        return self._conversations.get_conversation(
            user_id=user_id,
            conversation_id=conversation_id,
        )

    def rename_conversation(
        self,
        *,
        user_id: UUID,
        conversation_id: UUID,
        title: str,
    ) -> Conversation:
        return self._conversations.rename_conversation(
            user_id=user_id,
            conversation_id=conversation_id,
            title=title,
        )

    def edit_canvas_node(
        self,
        *,
        user_id: UUID,
        conversation_id: UUID,
        node_id: str,
        title: str,
        summary: str,
        expected_title: str,
        expected_summary: str | None,
        expected_version: int,
    ) -> Conversation:
        return self._conversations.edit_canvas_node(
            user_id=user_id,
            conversation_id=conversation_id,
            node_id=node_id,
            title=title,
            summary=summary,
            expected_title=expected_title,
            expected_summary=expected_summary,
            expected_version=expected_version,
        )

    def delete_conversation(self, *, user_id: UUID, conversation_id: UUID) -> None:
        self._conversations.delete_conversation(
            user_id=user_id,
            conversation_id=conversation_id,
        )

    def release_ids_by_turn(self, *, user_id: UUID, conversation_id: UUID):
        return self._conversations.release_ids_by_turn(
            user_id=user_id,
            conversation_id=conversation_id,
        )

    def find_run(self, *, user_id: UUID, idempotency_key: str):
        return self._conversations.find_run(
            user_id=user_id,
            idempotency_key=idempotency_key,
        )

    def request_cancel(self, *, user_id: UUID, run_id: UUID):
        run = self._conversations.request_cancel(user_id=user_id, run_id=run_id)
        self._conversations.commit()
        return run

    def heartbeat(self, *, user_id: UUID, run_id: UUID, lease_token: str | None = None) -> bool:
        run = self._conversations.find_run_by_id(user_id=user_id, run_id=run_id)
        if (
            run is None
            or run.status != "running"
            or run.cancel_requested
            or (lease_token is not None and run.lease_token != lease_token)
        ):
            return True
        renewed = self._conversations.checkpoint_run(
            user_id=user_id,
            run_id=run_id,
            lease_token=lease_token,
        )
        self._conversations.commit()
        return not renewed

    def get_recovery_runs(self, *, user_id: UUID, conversation_id: UUID):
        return self.get_conversation(
            user_id=user_id, conversation_id=conversation_id
        ).unfinished_runs

    def prepare_material_context(
        self,
        *,
        user_id: UUID,
        conversation_id: UUID | None,
        idempotency_key: str,
    ) -> tuple[UUID, UUID]:
        """Allocate an upload location without confirming a research start."""
        if self._ensure_research_draft is None:
            raise RuntimeError("research material storage is unavailable")
        if conversation_id is None:
            conversation_id = uuid5(NAMESPACE_URL, f"agent-files:{user_id}:{idempotency_key}")
            try:
                self.get_conversation(user_id=user_id, conversation_id=conversation_id)
            except ConversationNotFound:
                self._conversations.create_conversation(
                    user_id=user_id,
                    title="新对话",
                    conversation_id=conversation_id,
                )
        else:
            self.get_conversation(user_id=user_id, conversation_id=conversation_id)
        task_id = self._ensure_research_draft(
            user_id=user_id,
            conversation_id=conversation_id,
            project_title="对话资料",
        )
        self._conversations.commit()
        return conversation_id, task_id

    def run_turn(
        self,
        *,
        user_id: UUID,
        conversation_id: UUID | None,
        prompt: str,
        idempotency_key: str,
        workspace: Literal["agent", "research"] = "agent",
        web_search: bool = False,
        task_id: UUID | None = None,
        document_id: UUID | None = None,
        section_id: str | None = None,
        document_version: int | None = None,
        theory_plan_id: UUID | None = None,
        material_ids: tuple[UUID, ...] = (),
        reference_knowledge_base_id: UUID | None = None,
        mode: Literal["standard", "deep_research"] = "standard",
        deep_research_run_id: UUID | None = None,
        deep_research_action: Literal["clarify", "confirm", "skip"] | None = None,
        deep_research_selection: str | None = None,
        on_run_started: Callable[[UUID, UUID, bool], None] | None = None,
        on_delta: Callable[[str], None] | None = None,
        on_tool_event: Callable[[AgentToolEvent], None] | None = None,
        on_research_event: Callable[[AgentResearchEvent], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
    ) -> AgentTurnExecution:
        if not prompt.strip():
            raise ValueError("message must not be empty")
        material_ids = tuple(dict.fromkeys(material_ids))
        if len(material_ids) > 20:
            raise ValueError("an Agent turn accepts at most 20 research materials")
        existing_run = self._conversations.find_run(
            user_id=user_id,
            idempotency_key=idempotency_key,
        )
        if deep_research_run_id is not None:
            pending_run = self._conversations.find_run_by_id(
                user_id=user_id, run_id=deep_research_run_id
            )
            if pending_run is None or pending_run.idempotency_key != idempotency_key:
                raise ValueError("deep research session is invalid")
            existing_run = pending_run
        if deep_research_action is not None and existing_run is None:
            raise ValueError("research action requires an existing pending session")
        confirmed_plan: dict[str, object] | None = None
        research_required = False
        conversation: Conversation | None = None
        if existing_run is not None:
            if existing_run.is_teaching != self._teaching:
                raise ValueError(
                    "课堂任务请求与普通对话冲突。"
                    if self._teaching
                    else "请从课堂工作区继续教学任务。"
                )
            if conversation_id is not None and conversation_id != existing_run.conversation_id:
                raise ValueError("idempotency key belongs to another conversation")
            existing_conversation = self.get_conversation(
                user_id=user_id,
                conversation_id=existing_run.conversation_id,
            )
            task_id = _resolve_task_binding(
                conversations=self._conversations,
                user_id=user_id,
                conversation_id=existing_conversation.conversation_id,
                requested_task_id=task_id,
            )
            # Reading the conversation may have reclaimed an expired worker lease.
            existing_run = self._conversations.find_run_by_id(
                user_id=user_id, run_id=existing_run.run_id
            )
            persisted_material_ids = tuple(
                item.material_id for item in existing_run.material_attachments
            )
            if material_ids and material_ids != persisted_material_ids:
                raise ValueError("idempotent Agent run material scope does not match")
            if existing_run.status == "running":
                raise RunAlreadyActive(str(existing_run.conversation_id))
            if existing_run.request_snapshot:
                snapshot = existing_run.request_snapshot
                confirmed_plan = snapshot.get("_confirmed_research_plan")
                research_required = snapshot.get("_research_intent") == "research"
                if snapshot.get("_unavailable_materials"):
                    raise ResearchMaterialCitationUnavailable("interrupted run source was deleted")
                if not self._teaching:
                    prompt = str(snapshot.get("_execution_prompt") or snapshot["message"])
                workspace = snapshot.get("workspace", "agent")
                web_search = bool(snapshot.get("web_search", False))
                mode = snapshot.get("mode", "standard")
                document_id = _snapshot_uuid(snapshot, "document_id")
                section_id = snapshot.get("section_id")
                document_version = snapshot.get("document_version")
                theory_plan_id = _snapshot_uuid(snapshot, "theory_plan_id")
                material_ids = persisted_material_ids
                if existing_run.status not in {
                    "awaiting_clarification",
                    "awaiting_plan_confirmation",
                }:
                    deep_research_run_id = _snapshot_uuid(snapshot, "deep_research_run_id")
                    deep_research_action = snapshot.get("deep_research_action")
                    deep_research_selection = snapshot.get("deep_research_selection")

            if existing_run.status in {"awaiting_clarification", "awaiting_plan_confirmation"}:
                pending = _pending_research(existing_run)
                if pending is None:
                    raise ValueError("deep research session is missing its plan")
                if deep_research_action is None:
                    return AgentTurnExecution(
                        conversation=existing_conversation,
                        run_id=existing_run.run_id,
                        result=AgentRunResult(
                            answer="",
                            citations=(),
                            release_id=existing_run.knowledge_release_id or "",
                            provider=existing_run.provider,
                            model=existing_run.model,
                        ),
                        turn=None,
                        replayed=False,
                        tool_summary=existing_run.tool_summary,
                        pending_research=pending,
                    )
                if any(
                    other.run_id != existing_run.run_id
                    and other.updated_at >= existing_run.updated_at
                    for other in existing_conversation.unfinished_runs
                ) or any(
                    turn.user_message.created_at >= existing_run.updated_at
                    for turn in existing_conversation.turns
                ):
                    raise ValueError("已有更新的对话或提案，请确认最新研究提案。")
                research_required = True
                if deep_research_action == "clarify":
                    selection = (deep_research_selection or "").strip()
                    if not selection:
                        raise ValueError("research selection must not be empty")
                    prompt = f"{pending.get('prompt') or prompt}\n\n用户选择的研究重点：{selection}"
                elif deep_research_action == "skip":
                    prompt = (
                        str(pending.get("prompt") or prompt)
                        + "\n\n用户跳过了本次澄清，请采用合理默认范围生成研究方案，不要再次询问。"
                    )
                elif deep_research_action == "confirm":
                    if existing_run.status != "awaiting_plan_confirmation":
                        raise ValueError("research plan is not ready for confirmation")
                    prompt = str(pending.get("prompt") or prompt)
                    selection = str(pending.get("selected_intent") or "").strip()
                    if selection:
                        prompt = f"{prompt}\n\n用户确认的研究重点：{selection}"
                    confirmed_plan = {
                        "title": pending["title"],
                        "steps": list(pending["steps"]),
                    }
                    prompt = (
                        "执行已确认的深入研究。请主动完成多轮知识库检索、网页搜索并读取网页正文，"
                        "核对证据后直接输出详细研究结论；不要只输出研究起点、计划或‘研究完成’占位语。\n\n"
                        f"{prompt}\n\n用户确认的研究提案：\n"
                        + json.dumps(confirmed_plan, ensure_ascii=False)
                    )
            if existing_run.status == "completed" and existing_run.turn_id is not None:
                replayed_turn = _find_turn(existing_conversation, existing_run.turn_id)
                if replayed_turn is None:
                    raise RuntimeError("completed Agent run is missing its persisted turn")
                if on_run_started is not None:
                    on_run_started(existing_run.run_id, existing_run.conversation_id, True)
                return AgentTurnExecution(
                    conversation=existing_conversation,
                    run_id=existing_run.run_id,
                    result=_result_from_turn(
                        replayed_turn,
                        release_id=existing_run.knowledge_release_id or "",
                        provider=existing_run.provider,
                        model=existing_run.model,
                    ),
                    turn=replayed_turn,
                    replayed=True,
                    tool_summary=existing_run.tool_summary,
                )
            if conversation_id is None:
                conversation_id = existing_run.conversation_id
            elif conversation_id != existing_run.conversation_id:
                raise ValueError("idempotency key belongs to another conversation")
            conversation = existing_conversation
        else:
            if (
                conversation_id is None
                and task_id is not None
                and (workspace != "research" or self._bind_research_draft is None)
            ):
                raise ConversationTaskBindingConflict(
                    "A new conversation cannot be started with an unbound research task."
                )
            if conversation_id is not None:
                conversation = self.get_conversation(
                    user_id=user_id,
                    conversation_id=conversation_id,
                )
                task_id = _resolve_task_binding(
                    conversations=self._conversations,
                    user_id=user_id,
                    conversation_id=conversation.conversation_id,
                    requested_task_id=task_id,
                )
        if conversation is not None:
            if (
                reference_knowledge_base_id is not None
                and reference_knowledge_base_id != conversation.reference_knowledge_base_id
            ):
                raise ConversationTaskBindingConflict("切换课程资料需要新建对话。")
            reference_knowledge_base_id = conversation.reference_knowledge_base_id
        if reference_knowledge_base_id is not None:
            if self._shared_references is None:
                raise ValueError("课程资料暂不可用。")
            self._shared_references.application.require_read(user_id, reference_knowledge_base_id)
        if self._credits is not None:
            self._credits.ensure_can_start(user_id=user_id)
            self._conversations.commit()
        # The first library read can import a snapshot in its own SQLite transaction.
        # Finish that before creating the conversation, which acquires the write lock.
        tools = self._tools_factory()
        with self._atomic():
            conversation_was_created = conversation is None
            if conversation is None:
                conversation = self._conversations.create_conversation(
                    user_id=user_id,
                    title=prompt,
                    reference_knowledge_base_id=reference_knowledge_base_id,
                )
            if workspace == "research" or material_ids:
                if conversation_was_created and task_id is not None and self._bind_research_draft:
                    task_id = self._bind_research_draft(
                        user_id=user_id,
                        conversation_id=conversation.conversation_id,
                        task_id=task_id,
                    )
                elif task_id is None and self._ensure_research_draft:
                    task_id = self._ensure_research_draft(
                        user_id=user_id,
                        conversation_id=conversation.conversation_id,
                        project_title=prompt,
                    )
        # Deep research owns web evidence by product definition; the toggle is
        # only optional for ordinary Agent turns.
        if web_search or mode == "deep_research":
            enable_web_search = getattr(tools, "enable_web_search", None)
            if callable(enable_web_search):
                enable_web_search()
        enable_research_handoff_tools = getattr(tools, "enable_research_handoff_tools", None)
        # Deep research owns its full plan/retrieve/conclusion lifecycle. The
        # legacy handoff tool is available only to ordinary Agent turns; if it
        # is exposed here the model can bypass the research cards and jump to
        # the old “new research” flow before producing a conclusion.
        if callable(enable_research_handoff_tools) and mode != "deep_research":
            enable_research_handoff_tools()
        if workspace == "research":
            prepare_research_context = getattr(tools, "prepare_research_context", None)
            if callable(prepare_research_context):
                prepare_research_context(
                    user_id=user_id,
                    task_id=task_id,
                    document_id=document_id,
                    theory_plan_id=theory_plan_id,
                )
        if existing_run is not None:
            material_attachments = existing_run.material_attachments
        elif material_ids:
            if task_id is None:
                raise ValueError("research material attachments require a research task")
            pin_research_material_scope = getattr(tools, "pin_research_material_scope", None)
            if not callable(pin_research_material_scope):
                raise RuntimeError("research material attachments are unavailable")
            material_attachments = pin_research_material_scope(
                user_id=user_id,
                task_id=task_id,
                material_ids=material_ids,
            )
        else:
            material_attachments = ()
        runtime_identity = _runner_identity(self._runner)
        request_snapshot = {
            "conversation_id": str(conversation.conversation_id),
            "message": (
                existing_run.request_snapshot.get("message", prompt)
                if existing_run is not None
                else prompt
            ),
            "reference_knowledge_base_id": str(reference_knowledge_base_id)
            if reference_knowledge_base_id
            else None,
            "workspace": workspace,
            "web_search": web_search,
            "mode": mode,
            "task_id": str(task_id) if task_id else None,
            "document_id": str(document_id) if document_id else None,
            "section_id": section_id,
            "document_version": document_version,
            "theory_plan_id": str(theory_plan_id) if theory_plan_id else None,
            "material_ids": [str(item) for item in material_ids],
            "deep_research_run_id": str(deep_research_run_id) if deep_research_run_id else None,
            "deep_research_action": deep_research_action,
            "deep_research_selection": deep_research_selection,
            "_teaching": self._teaching,
            "_execution_prompt": prompt,
            "_confirmed_research_plan": confirmed_plan,
            "_research_intent": "research" if research_required else None,
            "_received_after_turn_id": (
                existing_run.request_snapshot.get("_received_after_turn_id")
                if existing_run is not None else
                str(conversation.turns[-1].turn_id) if conversation.turns else None
            ),
        }
        # On resume, keep only a validated original marker; never manufacture
        # one for historical rows or imply a later attempt used the same setup.
        prompt_manifest = None
        if existing_run is not None:
            prompt_manifest = AgentPromptManifest.read(existing_run.request_snapshot)
        elif self._initial_prompt_manifest is not None:
            prompt_manifest = self._initial_prompt_manifest()
        elif conversation_was_created and not self._teaching:
            # A server-created conversation cannot already have a run to
            # reclaim. Only try a wrapper's proof for that first INSERT.
            resolve_new_manifest = getattr(
                self._runner, "initial_prompt_manifest_for_new_conversation", None
            )
            if callable(resolve_new_manifest):
                prompt_manifest = resolve_new_manifest(user_id=user_id)

        def stored_snapshot() -> dict[str, object]:
            # Keep the existing billing/idempotency payload separate.
            if prompt_manifest is None:
                return request_snapshot
            return prompt_manifest.embed(request_snapshot)

        billing_resume = existing_run is not None and existing_run.status in {
            "awaiting_clarification", "awaiting_plan_confirmation", "failed", "interrupted",
        }
        run = self._conversations.start_run(
            user_id=user_id,
            conversation_id=conversation.conversation_id,
            idempotency_key=idempotency_key,
            knowledge_release_id=tools.release.knowledge_release_id,
            provider=runtime_identity.provider,
            model=runtime_identity.model,
            material_attachments=material_attachments,
            request_snapshot=stored_snapshot(),
        )
        self._conversations.commit()
        prior_summary = (
            tuple(item for item in run.tool_summary if item.get("kind") != "deep_research_pending")
            if existing_run is not None
            else ()
        )
        tool_events: list[AgentToolEvent] = []
        active_tool_calls: set[str] = set()
        tool_events_lock = threading.RLock()
        partial_answer = run.partial_answer
        received_delta = False
        last_checkpoint = 0.0
        last_cancel_check = 0.0
        persisted_cancelled = False

        finalization_pending = False

        def owns_run(expected_status: str = "running") -> bool:
            latest = self._conversations.find_run_by_id(user_id=user_id, run_id=run.run_id)
            return (
                latest is not None
                and latest.lease_token == run.lease_token
                and latest.status == expected_status
            )

        def cancelled() -> bool:
            nonlocal last_cancel_check, persisted_cancelled
            if is_cancelled is not None and is_cancelled():
                return True
            with tool_events_lock:
                if active_tool_calls:
                    return persisted_cancelled
                now = time.monotonic()
                if now - last_cancel_check >= 0.2:
                    last_cancel_check = now
                    latest = self._conversations.find_run_by_id(user_id=user_id, run_id=run.run_id)
                    persisted_cancelled = (
                        latest is None
                        or latest.cancel_requested
                        or latest.lease_token != run.lease_token
                        or latest.status != "running"
                    )
                return persisted_cancelled

        def saved_summary() -> tuple[dict[str, object], ...]:
            return (*prior_summary, *(_tool_summary(item) for item in tool_events))

        def safe_checkpoint() -> None:
            with tool_events_lock:
                if not active_tool_calls:
                    checkpoint()

        def checkpoint(*, force: bool = False) -> None:
            nonlocal last_checkpoint
            now = time.monotonic()
            if not force and now - last_checkpoint < 0.25:
                return
            if not self._conversations.checkpoint_run(
                user_id=user_id,
                run_id=run.run_id,
                lease_token=run.lease_token,
                partial_answer=partial_answer,
                tool_summary=saved_summary(),
            ):
                raise AgentInterrupted("Agent execution lease was replaced")
            self._conversations.commit()
            last_checkpoint = now

        def record_delta(delta: str) -> None:
            nonlocal partial_answer, received_delta
            if not received_delta:
                partial_answer = ""
                received_delta = True
            partial_answer += delta
            safe_checkpoint()
            if on_delta is not None:
                on_delta(delta)

        billing_context = None
        shared_access_check = None
        try:
            current = self.get_conversation(
                user_id=user_id,
                conversation_id=conversation.conversation_id,
            )
            planned_turn_id = uuid5(run.run_id, "turn")
            tools.agent_run_checkpoint = {
                "partial_answer": run.partial_answer,
                "tool_summary": list(prior_summary),
            }
            bind_agent_context = getattr(tools, "bind_agent_context", None)
            if callable(bind_agent_context):
                bind_agent_context(
                    user_id=user_id,
                    conversation_id=run.conversation_id,
                    agent_run_id=run.run_id,
                    agent_turn_id=planned_turn_id,
                    task_id=task_id,
                    document_id=document_id,
                    section_id=section_id,
                    document_version=document_version,
                    theory_plan_id=theory_plan_id,
                )
            bind_research_material_scope = getattr(tools, "bind_research_material_scope", None)
            if callable(bind_research_material_scope):
                bind_research_material_scope(run.material_attachments)
            if workspace == "research":
                enable_research_document_tools = getattr(
                    tools, "enable_research_document_tools", None
                )
                if callable(enable_research_document_tools):
                    enable_research_document_tools()
                enable_research_map = getattr(tools, "enable_research_map", None)
                if not callable(enable_research_map):
                    raise RuntimeError("research workspace tools are unavailable")
                enable_research_map(current.research_map)
            if on_run_started is not None:
                callback_kwargs = (
                    {"lease_token": run.lease_token}
                    if "lease_token" in signature(on_run_started).parameters
                    else {}
                )
                on_run_started(
                    run.run_id, run.conversation_id, run.status == "completed", **callback_kwargs
                )
            if run.status == "completed" and run.turn_id is not None:
                completed_turn = _find_turn(current, run.turn_id)
                if completed_turn is None:
                    raise RuntimeError("completed Agent run is missing its persisted turn")
                return AgentTurnExecution(
                    conversation=current,
                    run_id=run.run_id,
                    result=_result_from_turn(
                        completed_turn,
                        release_id=run.knowledge_release_id or tools.release.knowledge_release_id,
                        provider=run.provider,
                        model=run.model,
                    ),
                    turn=completed_turn,
                    replayed=True,
                    tool_summary=run.tool_summary,
                )

            if cancelled():
                raise AgentInterrupted("Agent run was interrupted by the client")

            if self._billing is not None:
                self._conversations.commit()
                billing_candidate = self._billing.open(
                    user_id=user_id,
                    run_id=run.run_id,
                    payload=request_snapshot,
                    before_network=lambda: checkpoint(force=True),
                    phase="teaching" if self._teaching else "agent_turn",
                    resume=billing_resume,
                    lease_token=run.lease_token,
                )
                billing_candidate.__enter__()
                billing_context = billing_candidate
            elif self._credits is not None:
                self._credits.reserve(user_id=user_id, run_id=run.run_id)
                self._conversations.commit()

            model_prompt = prompt
            if (
                not self._teaching
                and not getattr(tools, "allows_unattributed_model_context", True)
            ):
                if existing_run is not None:
                    # A saved execution prompt can also contain a generated research plan.
                    model_prompt = str(request_snapshot["message"])
                model_prompt = (
                    user_question_without_discussion_excerpt(model_prompt)
                    or "请说明你想讨论的问题。"
                )
            conversation_history = current.turns[-8:]
            if reference_knowledge_base_id is not None:
                self._shared_references.prepare(
                    user_id=user_id,
                    kb_id=reference_knowledge_base_id,
                    query=model_prompt,
                    tools=tools,
                )
                conversation_history = self._shared_references.filter_history(
                    user_id=user_id, kb_id=reference_knowledge_base_id, turns=conversation_history
                )
                shared_access_check = self._shared_references.guard(
                    user_id=user_id, kb_id=reference_knowledge_base_id,
                    tools=tools, turns=conversation_history,
                )
                shared_access_check()
                if billing_context is not None:
                    prior_check = billing_context.before_network

                    def check_before_network():
                        if prior_check:
                            prior_check()
                        shared_access_check()

                    billing_context.before_network = check_before_network
            # Shared evidence can be revoked and must not become unscoped personal memory.
            if self._memory_tools_factory is not None and reference_knowledge_base_id is None:
                tools.memory = self._memory_tools_factory(
                    user_id=user_id,
                    task_id=task_id,
                    conversation_id=current.conversation_id,
                    prompt=model_prompt,
                    run_id=run.run_id,
                )
            deep_research_started = mode == "deep_research" and confirmed_plan is not None

            def save_initial_title(title: str) -> None:
                nonlocal current
                normalized = " ".join(title.split()).strip("\"'“”‘’")[:48].strip()
                if not normalized:
                    return
                latest = self.get_conversation(
                    user_id=user_id,
                    conversation_id=current.conversation_id,
                )
                # Only replace the initial fallback; a manual rename during planning wins.
                if latest.title != current.title:
                    current = latest
                    return
                current = self._conversations.rename_conversation(
                    user_id=user_id,
                    conversation_id=current.conversation_id,
                    title=normalized,
                )
                # The answer's model telemetry writes through another database session.
                self._conversations.commit()

            # Only an explicit non-research decision permits conversation without a
            # plan. Missing decisions never authorize research, including on retries.
            needs_planning = not deep_research_started and (
                mode == "deep_research"
                or (
                    (
                        deep_research_action not in {"clarify", "confirm"}
                        or (
                            deep_research_action == "clarify"
                            and getattr(self._runner, "handles", lambda **_: False)(
                                prompt=prompt, tools=tools
                            )
                        )
                    )
                    and not (run.partial_answer or prior_summary)
                )
            )
            if needs_planning:
                prepare_research = getattr(self._runner, "prepare_research", None)
                planning_events: list[AgentResearchEvent] = []
                decision = None
                if callable(prepare_research):
                    prepare_kwargs = {
                        "prompt": model_prompt,
                        "conversation": conversation_history,
                        "on_event": planning_events.append,
                    }
                    parameters = signature(prepare_research).parameters
                    accepts_kwargs = any(
                        parameter.kind is Parameter.VAR_KEYWORD for parameter in parameters.values()
                    )
                    for name, value in {
                        "tools": tools,
                        "mode": mode,
                        "research_required": research_required,
                        "skip_clarification": deep_research_action == "skip",
                        "is_cancelled": cancelled,
                    }.items():
                        if name in parameters or accepts_kwargs:
                            prepare_kwargs[name] = value
                    if conversation_was_created and "on_title" in parameters:
                        prepare_kwargs["on_title"] = save_initial_title
                    try:
                        decision = prepare_research(**prepare_kwargs)
                    except (AgentInterrupted, BillingFailure):
                        raise
                    except Exception as error:
                        if mode == "deep_research":
                            raise ValueError("研究规划暂未完成，请重试；尚未开始研究。") from error
                        planning_events.clear()
                    if cancelled():
                        raise AgentInterrupted("Agent run was interrupted during planning")
                if planning_events:
                    planning_event = planning_events[-1]
                    if planning_event.kind not in {"ask", "plan"}:
                        raise ValueError("research planner returned an invalid stage")
                    if planning_event.kind == "plan" and (
                        not planning_event.payload.get("title")
                        or not planning_event.payload.get("steps")
                    ):
                        raise ValueError("研究提案尚未完整，请重试；尚未开始研究。")
                    if mode == "deep_research" or planning_event.kind == "ask":
                        state = (
                            "awaiting_clarification"
                            if planning_event.kind == "ask"
                            else "awaiting_plan_confirmation"
                        )
                        pending = {
                            "kind": "deep_research_pending",
                            "version": 1,
                            "state": state,
                            "prompt": prompt,
                            **dict(planning_event.payload),
                        }
                        if deep_research_selection:
                            pending["selected_intent"] = deep_research_selection
                        with self._atomic():
                            request_snapshot["_research_intent"] = "research"
                            if not self._conversations.checkpoint_run(
                                user_id=user_id,
                                run_id=run.run_id,
                                lease_token=run.lease_token,
                                request_snapshot=stored_snapshot(),
                                require_not_cancelled=True,
                            ):
                                raise AgentInterrupted("Agent execution lease was replaced")
                            self._conversations.finish_run(
                                run_id=run.run_id,
                                lease_token=run.lease_token,
                                status=state,
                                tool_summary=(pending,),
                            )
                            if self._credits is not None:
                                self._credits.release(user_id=user_id, run_id=run.run_id)
                            if billing_context is not None:
                                billing_context.finish("paused")
                        self._conversations.commit()
                        if on_research_event is not None:
                            on_research_event(planning_event)
                        return AgentTurnExecution(
                            conversation=current,
                            run_id=run.run_id,
                            result=AgentRunResult(
                                answer="",
                                citations=(),
                                release_id=(
                                    run.knowledge_release_id or tools.release.knowledge_release_id
                                ),
                                provider=run.provider,
                                model=run.model,
                            ),
                            turn=None,
                            replayed=False,
                            tool_summary=(pending,),
                            pending_research=pending,
                        )
                elif mode == "deep_research":
                    if decision != "conversation" or research_required:
                        raise ValueError("研究意图或提案尚未确认，请重试；尚未开始研究。")
                    model_prompt += (
                        "\n\n本轮已判断为非研究交流。自然回应用户，并结合语境简短提醒"
                        "可以使用普通模式继续聊天；不要宣称已替用户切换模式，"
                        "不要启动检索或研究，不要使用固定套话。"
                    )
            if deep_research_started:
                enable_deep_research = getattr(tools, "enable_deep_research", None)
                if callable(enable_deep_research):
                    enable_deep_research()

            def record_tool_event(event: AgentToolEvent) -> None:
                with tool_events_lock:
                    tool_events.append(event)
                    if event.phase == "started":
                        active_tool_calls.add(event.call_id)
                    else:
                        active_tool_calls.discard(event.call_id)
                if on_tool_event is not None:
                    on_tool_event(event)

            # 澄清、确认、执行各是一次独立调用，所以这里量到的就是真正跑研究那一段，不含
            # 用户思考的时间。仅已确认提案的执行阶段记为研究耗时。
            research_started_at = time.monotonic() if deep_research_started else None

            stream_runner = getattr(self._runner, "run_stream", None)
            if on_delta is not None and callable(stream_runner):
                runner_kwargs = {
                    "prompt": model_prompt,
                    "conversation": conversation_history,
                    "tools": tools,
                    "on_delta": record_delta,
                    "on_tool_event": record_tool_event,
                }
                if "is_cancelled" in __import__("inspect").signature(stream_runner).parameters:
                    runner_kwargs["is_cancelled"] = cancelled
                parameters = signature(stream_runner).parameters
                if "on_checkpoint" in parameters:
                    runner_kwargs["on_checkpoint"] = safe_checkpoint
                if "can_cancel" in parameters:
                    runner_kwargs["can_cancel"] = lambda: not active_tool_calls
                result = stream_runner(
                    **runner_kwargs,
                )
            else:
                result = self._runner.run(
                    prompt=model_prompt,
                    conversation=conversation_history,
                    tools=tools,
                )
            plan_display = getattr(tools, "theory_plan_display", "")
            if plan_display:
                suffix = f"\n\n{plan_display}"
                result = replace(result, answer=result.answer + suffix)
                if on_delta is not None:
                    record_delta(suffix)
            if deep_research_started and on_research_event is not None:
                on_research_event(
                    AgentResearchEvent(
                        kind="result",
                        payload={
                            "summary": result.answer,
                            "knowledge_count": sum(
                                1
                                for item in result.citations
                                if item.kind in {"entry", "theory", "source"}
                            ),
                            "web_count": sum(
                                1 for item in result.citations if item.source_kind == "web"
                            ),
                        },
                    )
                )
            if cancelled():
                raise AgentInterrupted("Agent run was interrupted by the client")
            citations = tuple(_agent_citation(item) for item in result.citations)
            evidence_ids = frozenset(tools.evidence)
            with self._atomic():
                if not self._conversations.checkpoint_run(
                    user_id=user_id,
                    run_id=run.run_id,
                    lease_token=run.lease_token,
                    require_not_cancelled=True,
                ):
                    raise AgentInterrupted("Agent execution lease was replaced")
                turn_result = self._conversations.append_turn(
                    user_id=user_id,
                    conversation_id=conversation.conversation_id,
                    idempotency_key=idempotency_key,
                    user_content=str(request_snapshot["message"]),
                    assistant_content=result.answer,
                    citations=citations,
                    evidence_ids=evidence_ids,
                    turn_id=planned_turn_id,
                )
                if self._credits is not None and self._billing is None:
                    self._credits.charge(
                        user_id=user_id,
                        run_id=run.run_id,
                        input_tokens=result.input_tokens,
                        output_tokens=result.output_tokens,
                        model=result.model,
                    )
                completed_tool_summary = (
                    *saved_summary(),
                    *_deep_research_summary(result, research_started_at),
                )
                self._conversations.finish_run(
                    run_id=run.run_id,
                    lease_token=run.lease_token,
                    status="completed",
                    turn_id=(turn_result.turn_id if isinstance(turn_result, AgentTurn) else None),
                    tool_summary=completed_tool_summary,
                    provider=result.provider,
                    model=result.model,
                )
                # The proposal repository requires a completed source run. If its
                # finalizer fails outside a savepoint, fence cleanup by this lease
                # and the exact completed state instead of leaving a success trace.
                finalization_pending = True
                if isinstance(turn_result, AgentTurn):
                    finalize_agent_turn = getattr(tools, "finalize_agent_turn", None)
                    if callable(finalize_agent_turn):
                        finalize_agent_turn(source_turn_id=turn_result.turn_id)
                finalization_pending = False
                if billing_context is not None:
                    billing_context.finish("success")
            if billing_context is not None:
                self._conversations.commit()
        except Exception as error:
            if self._rollback is not None:
                self._rollback()
            try:
                failure_status = (
                    "completed" if finalization_pending and owns_run("completed") else "running"
                )
                if owns_run(failure_status):
                    if failure_status == "running":
                        checkpoint(force=True)
                    if self._credits is not None:
                        self._credits.release(user_id=user_id, run_id=run.run_id)
                    error_message = (
                        CreditsDepleted.code if is_credit_shortage(error) else str(error)
                    )
                    self._conversations.finish_run(
                        run_id=run.run_id,
                        lease_token=run.lease_token,
                        status=(
                            "interrupted"
                            if isinstance(error, AgentInterrupted) and failure_status == "running"
                            else "failed"
                        ),
                        error=None if isinstance(error, AgentInterrupted) else error_message,
                        tool_summary=saved_summary(),
                        expected_status=failure_status,
                    )
                    self._conversations.commit()
            except BaseException:
                if self._rollback is not None:
                    self._rollback()
                raise
            finally:
                if billing_context is not None:
                    billing_context.finish(
                        "cancelled" if isinstance(error, AgentInterrupted) else "error"
                    )
            raise
        finally:
            if billing_context is not None:
                billing_context.__exit__(None, None, None)
        if isinstance(turn_result, IdempotentTurn):
            refreshed = self.get_conversation(
                user_id=user_id,
                conversation_id=conversation.conversation_id,
            )
            replayed_turn = _find_turn(refreshed, turn_result.turn_id)
            if replayed_turn is None:
                raise RuntimeError("idempotent Agent run is missing its persisted turn")
            return AgentTurnExecution(
                conversation=refreshed,
                run_id=run.run_id,
                result=_result_from_turn(
                    replayed_turn,
                    release_id=run.knowledge_release_id or tools.release.knowledge_release_id,
                    provider=run.provider,
                    model=run.model,
                ),
                turn=replayed_turn,
                replayed=True,
                tool_summary=saved_summary(),
            )
        refreshed = self.get_conversation(
            user_id=user_id,
            conversation_id=conversation.conversation_id,
        )
        return AgentTurnExecution(
            conversation=refreshed,
            run_id=run.run_id,
            result=result,
            turn=turn_result,
            replayed=False,
            tool_summary=completed_tool_summary,
        )


def _agent_citation(item) -> AgentCitation:
    return AgentCitation(
        citation_id=item.citation_id,
        label=item.label,
        kind=item.kind,  # type: ignore[arg-type]
        excerpt=item.excerpt,
        knowledge_id=item.knowledge_id,
        source_id=item.source_id,
        source_kind=item.source_kind,
        material_id=item.material_id,
        parse_id=item.parse_id,
        segment_id=item.segment_id,
        locator=dict(item.locator) if item.locator is not None else None,
        deleted=item.deleted,
        knowledge_base_id=item.knowledge_base_id,
    )


def _find_turn(conversation: Conversation, turn_id: UUID) -> AgentTurn | None:
    return next((turn for turn in conversation.turns if turn.turn_id == turn_id), None)


def _result_from_turn(
    turn: AgentTurn,
    *,
    release_id: str,
    provider: str,
    model: str,
) -> AgentRunResult:
    return AgentRunResult(
        answer=turn.assistant_message.content,
        citations=tuple(_evidence_from_citation(item) for item in turn.assistant_message.citations),
        release_id=release_id,
        provider=provider,
        model=model,
    )


def _runner_identity(runner: SubjectAgentRunner) -> AgentRuntimeIdentity:
    identity = getattr(runner, "runtime_identity", None)
    provider = str(getattr(identity, "provider", "pydantic-ai")).strip()
    model = str(getattr(identity, "model", "knowledge-agent")).strip()
    if not provider or not model:
        raise ValueError("Agent runtime provider and model must not be empty")
    return AgentRuntimeIdentity(provider=provider, model=model)


def _pending_research(run) -> dict[str, object] | None:
    for item in run.tool_summary:
        if item.get("kind") == "deep_research_pending":
            return dict(item)
    return None


def _resolve_task_binding(
    *,
    conversations: ConversationService,
    user_id: UUID,
    conversation_id: UUID,
    requested_task_id: UUID | None,
) -> UUID | None:
    """Use only the task already bound to this conversation.

    A missing request task is resolved from the binding so the shared Agent
    conversation can be reopened without duplicating context.  Supplying a
    different task (or attaching one to an unbound conversation) is rejected
    before a run or tool scope is created.
    """

    bound_task_id = conversations.get_research_task_id(
        user_id=user_id,
        conversation_id=conversation_id,
    )
    if requested_task_id is not None and requested_task_id != bound_task_id:
        raise ConversationTaskBindingConflict(
            "The conversation is already bound to a different research task."
        )
    return bound_task_id


def _evidence_from_citation(item):
    return AgentEvidence(
        citation_id=item.citation_id,
        label=item.label,
        kind=item.kind,
        excerpt=item.excerpt or "",
        knowledge_id=item.knowledge_id,
        source_id=item.source_id,
        source_kind=item.source_kind,
        material_id=item.material_id,
        parse_id=item.parse_id,
        segment_id=item.segment_id,
        locator=dict(item.locator) if item.locator is not None else None,
        deleted=item.deleted,
        knowledge_base_id=item.knowledge_base_id,
    )


def _deep_research_summary(
    result: AgentRunResult,
    started_at: float | None,
) -> tuple[dict[str, object], ...]:
    """一条深入研究结束的留痕，让重开对话时还能还原那张研究完成卡片。

    走的是工具轨迹这条已有通道（研究地图的画布补丁也存在这里），所以不必为它单开
    一个契约字段；前端按 tool 名把它挑出来，不当普通工具调用展示。
    """
    if started_at is None:
        return ()
    return (
        {
            "tool": "deep_research",
            "phase": "finished",
            "call_id": "deep-research",
            "output": {
                "schema_version": 1,
                "elapsed_seconds": round(time.monotonic() - started_at, 1),
                "knowledge_count": sum(
                    1 for item in result.citations if item.kind in {"entry", "theory", "source"}
                ),
                "web_count": sum(1 for item in result.citations if item.source_kind == "web"),
            },
        },
    )


def _tool_summary(event: AgentToolEvent) -> dict[str, object]:
    summary: dict[str, object] = {
        "tool": event.tool,
        "phase": event.phase,
        "call_id": event.call_id,
    }
    if event.input is not None:
        summary["input"] = _sanitize_tool_value(dict(event.input))
    if event.output is not None:
        summary["output"] = _sanitize_tool_value(event.output)
    if event.detail is not None:
        summary["detail"] = event.detail
    if event.error is not None:
        summary["error"] = event.error
    return summary


def _sanitize_tool_value(value):
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dict):
        return {str(key): _sanitize_tool_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_sanitize_tool_value(item) for item in value]
    return {"type": type(value).__name__}


def _snapshot_uuid(snapshot: dict[str, object], key: str) -> UUID | None:
    value = snapshot.get(key)
    return UUID(str(value)) if value else None
