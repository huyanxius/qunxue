"""SDK tools for locating and reading the published knowledge catalogue."""

from collections.abc import Callable, Mapping, Sequence

from pydantic_ai import Agent, RunContext

from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.modules.agent_conversation import AgentToolEvent

_CatalogueResults = Sequence[Mapping[str, object]]
_TraceItems = Callable[[_CatalogueResults], list[dict[str, object]]]


def register_catalogue_search(
    agent: Agent[KnowledgeToolRegistry, str],
    emit_tool_event: Callable[[AgentToolEvent], None],
    tool_call_id: Callable[[RunContext[KnowledgeToolRegistry], str], str],
    *,
    select_result_evidence: Callable[[KnowledgeToolRegistry, _CatalogueResults], None],
    trace_items: _TraceItems,
    trace_detail: Callable[[int, list[dict[str, object]]], str],
) -> None:
    @agent.tool
    def search_knowledge(
        ctx: RunContext[KnowledgeToolRegistry], query: str
    ) -> list[dict[str, object]] | dict[str, object]:
        """按语义问题检索群学知识库。

        社会学概念、理论和社会现象的解释、比较或分析默认先调用本工具取得依据，
        包括“什么是异化”这类简短概念问题。由模型根据语义和对话历史决定调用，
        并把问题提炼成真正的社会学概念或现象查询；不要检索工具规则、调用策略、
        能力边界、流程控制、问候或针对 Tool 行为的元反馈。空结果会返回模型，
        普通模式最多 3 次；深入研究按未解决的子问题调整查询继续判断。
        """
        call_id = tool_call_id(ctx, "search_knowledge")
        emit_tool_event(
            AgentToolEvent(
                tool="search_knowledge",
                phase="started",
                call_id=call_id,
                input={"query": query},
                detail="正在检索知识库",
            )
        )
        try:
            result = ctx.deps.search_knowledge(query)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="search_knowledge",
                    phase="failed",
                    call_id=call_id,
                    input={"query": query},
                    detail="知识库检索暂时失败",
                    error="knowledge_search_failed",
                )
            )
            return {
                "error": "knowledge_search_failed",
                "message": (
                    "知识库检索暂时失败，本次没有取得知识库证据。"
                    "请继续判断，并向用户明确说明证据边界。"
                ),
                "retryable": True,
            }
        select_result_evidence(ctx.deps, result)
        items = trace_items(result)
        detail = trace_detail(len(result), items)
        emit_tool_event(
            AgentToolEvent(
                tool="search_knowledge",
                phase="finished",
                call_id=call_id,
                input={"query": query},
                output={"result_count": len(result), "items": items},
                detail=detail,
            )
        )
        return result


def register_catalogue_reads(
    agent: Agent[KnowledgeToolRegistry, str],
    emit_tool_event: Callable[[AgentToolEvent], None],
    tool_call_id: Callable[[RunContext[KnowledgeToolRegistry], str], str],
    *,
    trace_items: _TraceItems,
    trace_excerpt: Callable[[object], str | None],
) -> None:
    @agent.tool
    def read_knowledge_entry(
        ctx: RunContext[KnowledgeToolRegistry], knowledge_id: str
    ) -> dict[str, object]:
        """读取一次检索或目录预览实际返回的知识条目全文。

        只使用工具实际返回的 knowledge_id；不要猜测 ID，也不要把目录 node_id 当成条目 ID。
        """
        call_id = tool_call_id(ctx, "read_knowledge_entry")
        emit_tool_event(
            AgentToolEvent(
                tool="read_knowledge_entry",
                phase="started",
                call_id=call_id,
                input={"knowledge_id": knowledge_id},
                detail="正在读取知识条目",
            )
        )
        try:
            result = ctx.deps.read_knowledge_entry(knowledge_id)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_knowledge_entry",
                    phase="failed",
                    call_id=call_id,
                    input={"knowledge_id": knowledge_id},
                    detail="知识条目读取暂时失败",
                    error="knowledge_entry_read_failed",
                )
            )
            raise
        found = "error" not in result
        emit_tool_event(
            AgentToolEvent(
                tool="read_knowledge_entry",
                phase="finished",
                call_id=call_id,
                input={"knowledge_id": knowledge_id},
                output={
                    "found": found,
                    "knowledge_id": knowledge_id,
                    "title": result.get("title"),
                    "excerpt": trace_excerpt(result.get("content")),
                },
                detail=(
                    f"已读取知识条目：{result.get('title', knowledge_id)}"
                    if found
                    else "当前知识库没有这个条目"
                ),
            )
        )
        return result

    @agent.tool
    def read_sources(
        ctx: RunContext[KnowledgeToolRegistry], source_ids: list[str]
    ) -> list[dict[str, object]] | dict[str, object]:
        """读取当前知识条目已授权的来源信息。

        仅在用户要求出处、原始文献或可核验来源时使用，并且 source_ids 必须来自先前读取的条目。
        """
        call_id = tool_call_id(ctx, "read_sources")
        safe_source_ids = list(source_ids)
        emit_tool_event(
            AgentToolEvent(
                tool="read_sources",
                phase="started",
                call_id=call_id,
                input={"source_ids": safe_source_ids},
                detail="正在读取来源",
            )
        )
        try:
            result = ctx.deps.read_sources(source_ids)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="read_sources",
                    phase="failed",
                    call_id=call_id,
                    input={"source_ids": safe_source_ids},
                    detail="来源读取暂时失败",
                    error="source_read_failed",
                )
            )
            raise
        emit_tool_event(
            AgentToolEvent(
                tool="read_sources",
                phase="finished",
                call_id=call_id,
                input={"source_ids": safe_source_ids},
                output={
                    "result_count": len(result),
                    "items": trace_items(result),
                },
                detail=_source_trace_detail(result, trace_items),
            )
        )
        return result

    @agent.tool
    def browse_knowledge_directory(
        ctx: RunContext[KnowledgeToolRegistry],
        query: str | None = None,
        limit: int = 24,
    ) -> list[dict[str, object]] | dict[str, object]:
        """浏览群学知识库的目录结构。

        适合用户询问知识库覆盖范围、学科目录或想从目录探索时使用；普通问答优先直接回答，
        已有明确概念时优先 search_knowledge，不要用目录浏览替代检索。传入 query 时只返回
        相关目录；不传 query 时只返回顶层目录。返回的 node_id 不是 knowledge_id。
        """
        call_id = tool_call_id(ctx, "browse_knowledge_directory")
        safe_limit = max(1, min(limit, 40))
        tool_input: dict[str, object] = {"limit": safe_limit}
        if query is not None:
            tool_input["query"] = query
        emit_tool_event(
            AgentToolEvent(
                tool="browse_knowledge_directory",
                phase="started",
                call_id=call_id,
                input=tool_input,
                detail="正在浏览知识目录",
            )
        )
        try:
            result = ctx.deps.browse_knowledge_directory(query=query, limit=safe_limit)
        except Exception:
            emit_tool_event(
                AgentToolEvent(
                    tool="browse_knowledge_directory",
                    phase="failed",
                    call_id=call_id,
                    input=tool_input,
                    detail="知识目录读取暂时失败",
                    error="knowledge_directory_browse_failed",
                )
            )
            raise
        emit_tool_event(
            AgentToolEvent(
                tool="browse_knowledge_directory",
                phase="finished",
                call_id=call_id,
                input=tool_input,
                output={
                    "result_count": len(result),
                    "items": trace_items(result),
                },
                detail=_directory_trace_detail(result, trace_items),
            )
        )
        return result


def _source_trace_detail(values: _CatalogueResults, trace_items: _TraceItems) -> str:
    items = trace_items(values)
    labels = [str(item.get("title") or item.get("source_id")) for item in items]
    return f"找到 {len(values)} 个来源" + (f"：{'；'.join(labels)}" if labels else "")


def _directory_trace_detail(values: _CatalogueResults, trace_items: _TraceItems) -> str:
    items = trace_items(values)
    labels = []
    for item in items[:3]:
        title = item.get("title") or item.get("node_id")
        entries = item.get("entries")
        if entries:
            entry_titles = "、".join(
                str(entry.get("title")) for entry in entries if entry.get("title")
            )
            labels.append(f"{title}（{entry_titles}）")
        else:
            labels.append(str(title))
    return f"找到 {len(values)} 个目录节点" + (f"：{'；'.join(labels)}" if labels else "")
