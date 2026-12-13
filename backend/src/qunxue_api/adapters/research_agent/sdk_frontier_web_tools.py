"""SDK bindings for local frontier discovery and turn-scoped public web retrieval."""

from collections.abc import Callable, Mapping, Sequence

from pydantic_ai import Agent, RunContext, ToolDefinition

from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.modules.agent_conversation import AgentToolEvent

_WebResults = Sequence[Mapping[str, object]]


def register_frontier_search(agent: Agent[KnowledgeToolRegistry, str]) -> None:
    """Local frontier discovery precedes catalogue search, even with web disabled."""

    @agent.tool
    def search_frontier(
        ctx: RunContext[KnowledgeToolRegistry], query: str, since_days: int | None = None
    ) -> dict:
        """检索最新研究与实践前沿。最近/今年/趋势问题同时检索稳定知识与本工具。

        leads 仅供文献发现，绝不能作为结论证据。evidence 保留材料资格和来源，
        实践报道不能推断因果成效。缺论文精确日期时 since_days 会排除该条目，
        可不传时间参数查找尚待核实的文献线索。返回 mode=lexical，不是向量检索。
        """
        return ctx.deps.search_frontier(query, since_days)


def register_web_retrieval(
    agent: Agent[KnowledgeToolRegistry, str],
    emit_tool_event: Callable[[AgentToolEvent], None],
    tool_call_id: Callable[[RunContext[KnowledgeToolRegistry], str], str],
    *,
    append_result_evidence: Callable[[KnowledgeToolRegistry, _WebResults], None],
    trace_items: Callable[[_WebResults], list[dict[str, object]]],
) -> None:
    """Search results are leads; only a successful page read adds evidence."""

    @agent.tool(prepare=_prepare_web_tool)
    def search_web(
        ctx: RunContext[KnowledgeToolRegistry], query: str, limit: int = 5
    ) -> list[dict[str, object]] | dict[str, object]:
        """搜索公开网页。

        先把要回答的问题改写成你会输入网页搜索框的短查询；不要把工具反馈、
        元问题或整段聊天原样传入。需要互补角度时，分次调用本工具。
        """

        safe_limit = max(1, min(int(limit), 50))
        call_id = tool_call_id(ctx, "search_web")
        tool_input = {"query": query, "limit": safe_limit}
        emit_tool_event(
            AgentToolEvent(
                tool="search_web",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在搜索公开网页",
            )
        )
        try:
            result = ctx.deps.search_web(query, limit=safe_limit)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="search_web",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="联网搜索暂时失败",
                    error="web_search_failed",
                )
            )
            return {
                "error": "web_search_failed",
                "message": "联网搜索暂时失败，本轮没有取得网页证据。",
                "retryable": False,
            }
        if isinstance(result, dict):
            emit_tool_event(
                AgentToolEvent(
                    tool="search_web",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail=str(result.get("message") or "联网搜索未返回网页证据"),
                    error=str(result.get("error") or "web_search_failed"),
                )
            )
            return result
        emit_tool_event(
            AgentToolEvent(
                tool="search_web",
                phase="finished",
                call_id=call_id,
                input=tool_input,
                output={"result_count": len(result), "items": trace_items(result)},
                detail=f"找到 {len(result)} 个网页结果",
            )
        )
        return result

    @agent.tool(prepare=_prepare_web_read_tool)
    def read_web_page(ctx: RunContext[KnowledgeToolRegistry], url: str) -> dict[str, object]:
        """直接读取用户提供或检索发现的网页正文，并登记可引用来源。"""

        call_id = tool_call_id(ctx, "read_web_page")
        tool_input = {"url": url}
        emit_tool_event(
            AgentToolEvent(
                tool="read_web_page",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在读取网页正文",
            )
        )
        try:
            result = ctx.deps.read_web_page(url)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_web_page",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="网页正文暂时无法读取",
                    error="web_page_read_failed",
                )
            )
            return {
                "error": "web_page_read_failed",
                "message": "网页正文暂时无法读取，不能把搜索摘要当作原文。",
                "retryable": False,
            }
        append_result_evidence(ctx.deps, [result])
        emit_tool_event(
            AgentToolEvent(
                tool="read_web_page",
                phase="finished",
                call_id=call_id,
                input=tool_input,
                output={"result_count": 1, "items": trace_items([result])},
                detail=f"已读取网页：{result.get('title') or url}",
            )
        )
        return result


def _prepare_web_tool(
    ctx: RunContext[KnowledgeToolRegistry],
    definition: ToolDefinition,
) -> ToolDefinition | None:
    """Expose open-web tools only when the user enables them for this turn."""

    return (
        definition
        if getattr(ctx.deps, "web_search_enabled", False)
        and callable(getattr(ctx.deps, definition.name, None))
        else None
    )


def _prepare_web_read_tool(
    ctx: RunContext[KnowledgeToolRegistry],
    definition: ToolDefinition,
) -> ToolDefinition | None:
    return (
        definition
        if getattr(ctx.deps, "web_read_enabled", getattr(ctx.deps, "web_search_enabled", False))
        and callable(getattr(ctx.deps, definition.name, None))
        else None
    )
