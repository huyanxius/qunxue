"""Pydantic AI research document tool registrations and lifecycle events."""

from collections.abc import Callable

from pydantic_ai import Agent, RunContext, ToolDefinition

from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.modules.agent_conversation import AgentToolEvent


def register_document_tools(
    agent: Agent[KnowledgeToolRegistry, str],
    emit_tool_event: Callable[[AgentToolEvent], None],
    tool_call_id: Callable[[RunContext[KnowledgeToolRegistry], str], str],
    prepare: Callable[[RunContext[KnowledgeToolRegistry], ToolDefinition], ToolDefinition | None],
    completed_write_result: Callable[
        [KnowledgeToolRegistry, str, dict[str, object]], dict[str, object] | None
    ],
    model_write_receipt: Callable[[dict[str, object]], dict[str, object]],
) -> None:
    @agent.tool(prepare=prepare)
    def read_research_document(
        ctx: RunContext[KnowledgeToolRegistry],
        document_id: str,
    ) -> dict[str, object]:
        """读取当前用户的一份研究文档及其固定知识发布版本。"""

        call_id = tool_call_id(ctx, "read_research_document")
        tool_input = {"document_id": document_id}
        emit_tool_event(
            AgentToolEvent(
                tool="read_research_document",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在读取研究文档",
            )
        )
        try:
            result = ctx.deps.read_research_document(document_id)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_research_document",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="研究文档读取失败",
                    error="research_document_read_failed",
                )
            )
            return {
                "error": "research_document_unavailable",
                "document_id": document_id,
            }
        emit_tool_event(
            AgentToolEvent(
                tool="read_research_document",
                phase="finished",
                call_id=call_id,
                input=tool_input,
                output={
                    "document_id": result.get("document_id"),
                    "version": result.get("version"),
                    "knowledge_release_id": result.get("knowledge_release_id"),
                    "section_count": len(result.get("sections", [])),
                    "error": result.get("error"),
                },
                detail=(
                    "研究文档不可用"
                    if result.get("error")
                    else f"已读取研究文档 v{result.get('version')}"
                ),
            )
        )
        return result

    @agent.tool(prepare=prepare)
    def propose_document_revision(
        ctx: RunContext[KnowledgeToolRegistry],
        replacement_content: str,
        rationale: str,
        document_id: str | None = None,
        expected_version: int | None = None,
        section_id: str | None = None,
    ) -> dict[str, object]:
        """为一个文档章节生成待用户接受或拒绝的修改建议。

        此工具不会修改文档；正式写入只能由用户审批建议后发生。
        """

        call_id = tool_call_id(ctx, "propose_document_revision")
        tool_input = {
            "document_id": document_id,
            "expected_version": expected_version,
            "section_id": section_id,
            "replacement_content": replacement_content,
            "rationale": rationale,
        }
        emit_tool_event(
            AgentToolEvent(
                tool="propose_document_revision",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在生成文档修改建议",
            )
        )
        try:
            previous = completed_write_result(
                ctx.deps, "propose_document_revision", tool_input
            )
            result = (
                previous
                if previous is not None
                else ctx.deps.propose_document_revision(**tool_input)
            )
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="propose_document_revision",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="文档修改建议生成失败",
                    error="research_document_proposal_failed",
                )
            )
            return {
                "error": "research_document_proposal_unavailable",
                "document_id": document_id,
                "section_id": section_id,
            }
        emit_tool_event(
            AgentToolEvent(
                tool="propose_document_revision",
                phase="finished",
                call_id=call_id,
                input=tool_input,
                output=result,
                detail=(
                    "修改建议未通过校验"
                    if result.get("error")
                    else "已生成待用户接受或拒绝的修改建议；文档尚未修改"
                ),
            )
        )
        # The before/after text is for human review. The model already has
        # its proposed change and can use the policy-checked read tool.
        return model_write_receipt(result)

    @agent.tool(prepare=prepare)
    def propose_document_creation(
        ctx: RunContext[KnowledgeToolRegistry],
        title: str,
        sections: list[dict[str, object]],
        rationale: str,
    ) -> dict[str, object]:
        """为已确认理论方案生成恰好包含 12 个规范章节的待审批研究框架草案。"""

        call_id = tool_call_id(ctx, "propose_document_creation")
        tool_input = {"title": title, "sections": sections, "rationale": rationale}
        emit_tool_event(
            AgentToolEvent(
                tool="propose_document_creation",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在生成研究框架草案建议",
            )
        )
        try:
            previous = completed_write_result(
                ctx.deps, "propose_document_creation", tool_input
            )
            result = (
                previous
                if previous is not None
                else ctx.deps.propose_document_creation(**tool_input)
            )
        except Exception:
            result = {
                "error": "research_document_proposal_unavailable",
                "message": "研究框架草案建议暂时无法生成。",
            }
        emit_tool_event(
            AgentToolEvent(
                tool="propose_document_creation",
                phase="finished" if not result.get("error") else "failed",
                call_id=call_id,
                input=tool_input,
                output=result,
                detail=(
                    "已生成待用户审批的研究框架草案"
                    if not result.get("error")
                    else str(result.get("message", "研究框架草案生成失败"))
                ),
                error="research_document_proposal_failed" if result.get("error") else None,
            )
        )
        return model_write_receipt(result)
