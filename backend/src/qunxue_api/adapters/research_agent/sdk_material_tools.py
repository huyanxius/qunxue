"""Pydantic AI read tools for task-bound personal research materials."""

from collections.abc import Callable, Mapping, Sequence

from pydantic_ai import Agent, RunContext, ToolDefinition

from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.adapters.retrieval.errors import RetrievalPipelineUnavailable
from qunxue_api.modules.agent_conversation import AgentToolEvent

_MaterialResults = Sequence[Mapping[str, object]]


def register_material_reads(
    agent: Agent[KnowledgeToolRegistry, str],
    emit_tool_event: Callable[[AgentToolEvent], None],
    tool_call_id: Callable[[RunContext[KnowledgeToolRegistry], str], str],
    *,
    append_result_evidence: Callable[[KnowledgeToolRegistry, _MaterialResults], None],
    trace_items: Callable[[_MaterialResults], list[dict[str, object]]],
    trace_detail: Callable[[_MaterialResults], str],
) -> None:
    @agent.tool(prepare=_prepare_material_tool)
    def search_research_materials(
        ctx: RunContext[KnowledgeToolRegistry], query: str, limit: int = 5
    ) -> list[dict[str, object]] | dict[str, object]:
        """检索当前研究任务中用户上传且仍有效的个人材料片段。

        结果总是带有 ``research_material`` 类型、稳定 segment locator 和
        ``personal_material`` 来源标记；工具不会访问其他任务或已删除正文。
        """
        safe_limit = max(1, min(int(limit), 50))
        call_id = tool_call_id(ctx, "search_research_materials")
        tool_input = {"query": query, "limit": safe_limit}
        emit_tool_event(
            AgentToolEvent(
                tool="search_research_materials",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在检索个人研究材料",
            )
        )
        try:
            result = ctx.deps.search_research_materials(query, limit=safe_limit)
        except RetrievalPipelineUnavailable:
            emit_tool_event(
                AgentToolEvent(
                    tool="search_research_materials",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="个人材料检索暂时失败",
                    error="research_material_search_failed",
                )
            )
            raise
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="search_research_materials",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="个人材料检索暂时失败",
                    error="research_material_search_failed",
                )
            )
            return {
                "error": "research_material_search_failed",
                "message": "个人研究材料检索暂时失败，请继续判断证据边界。",
                "retryable": True,
            }
        if isinstance(result, list):
            if result:
                append_result_evidence(ctx.deps, result)
            count = len(result)
            output = {"result_count": count, "items": trace_items(result)}
            detail = trace_detail(result)
        else:
            output = result
            detail = str(result.get("message", "当前没有绑定个人研究材料"))
        emit_tool_event(
            AgentToolEvent(
                tool="search_research_materials",
                phase="finished" if isinstance(result, list) else "failed",
                call_id=call_id,
                input=tool_input,
                output=output,
                detail=detail,
                error=None if isinstance(result, list) else str(result.get("error")),
            )
        )
        return result

    @agent.tool(prepare=_prepare_material_tool)
    def read_research_material_context(
        ctx: RunContext[KnowledgeToolRegistry],
        material_id: str,
        segment_id: str | None = None,
        parse_id: str | None = None,
        before: int = 2,
        after: int = 2,
    ) -> dict[str, object]:
        """用 material_id 直接打开文件；省略 segment_id 从正文开头读，无需先搜索。

        长文件可用结果中的 next_segment_id 继续读取后文。
        重解析后重新打开历史引用时，必须把引用携带的 ``parse_id``
        一并传入；省略它只读取材料当前解析版本。
        """
        safe_before = max(0, min(int(before), 4))
        safe_after = max(0, min(int(after), 4))
        call_id = tool_call_id(ctx, "read_research_material_context")
        tool_input = {
            "material_id": material_id,
            "segment_id": segment_id,
            "parse_id": parse_id,
            "before": safe_before,
            "after": safe_after,
        }
        emit_tool_event(
            AgentToolEvent(
                tool="read_research_material_context",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在读取个人材料原文上下文",
            )
        )
        try:
            if parse_id is None:
                # Keep the call compatible with older test doubles and
                # adapters while the optional argument rolls out.
                result = ctx.deps.read_research_material_context(
                    material_id,
                    segment_id,
                    before=safe_before,
                    after=safe_after,
                )
            else:
                result = ctx.deps.read_research_material_context(
                    material_id,
                    segment_id,
                    parse_id=parse_id,
                    before=safe_before,
                    after=safe_after,
                )
        except RetrievalPipelineUnavailable:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_research_material_context",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="个人材料原文读取暂时失败",
                    error="research_material_context_failed",
                )
            )
            raise
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_research_material_context",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="个人材料原文读取暂时失败",
                    error="research_material_context_failed",
                )
            )
            return {
                "error": "research_material_context_failed",
                "material_id": material_id,
                "segment_id": segment_id,
            }
        found = "error" not in result
        if found:
            # Consecutive file reads contribute to one comparison's evidence.
            append_result_evidence(ctx.deps, [result])
        emit_tool_event(
            AgentToolEvent(
                tool="read_research_material_context",
                phase="finished" if found else "failed",
                call_id=call_id,
                input=tool_input,
                output={
                    "found": found,
                    "material_id": material_id,
                    "segment_id": segment_id,
                    "locator": result.get("locator"),
                    "context_count": len(result.get("context", []))
                    if isinstance(result.get("context"), list)
                    else 0,
                },
                detail="已读取个人材料原文上下文" if found else "没有找到当前材料片段",
                error=None if found else str(result.get("error")),
            )
        )
        return result


def _prepare_material_tool(
    ctx: RunContext[KnowledgeToolRegistry],
    definition: ToolDefinition,
) -> ToolDefinition | None:
    """Expose personal-material tools only for an authorized bound task."""

    return (
        definition
        if getattr(ctx.deps, "research_material_tools_enabled", False)
        and callable(getattr(ctx.deps, definition.name, None))
        else None
    )
