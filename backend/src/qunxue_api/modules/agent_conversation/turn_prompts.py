"""Static, content-free instructions used across one research conversation."""

from typing import NamedTuple


class _ResearchTurnPrompts(NamedTuple):
    selected_focus: str = "\n\n用户选择的研究重点："
    skip: str = "\n\n用户跳过了本次澄清，请采用合理默认范围生成研究方案，不要再次询问。"
    confirmed_focus: str = "\n\n用户确认的研究重点："
    execute: str = (
        "执行已确认的深入研究。请主动完成多轮知识库检索、网页搜索并读取网页正文，"
        "核对证据后直接输出详细研究结论；不要只输出研究起点、计划或‘研究完成’占位语。\n\n"
    )
    proposal: str = "\n\n用户确认的研究提案：\n"
    no_context: str = "请说明你想讨论的问题。"
    conversation: str = (
        "\n\n本轮已判断为非研究交流。自然回应用户，"
        "并结合语境简短提醒可以使用普通模式继续聊天；不要宣称已替用户切换模式，"
        "不要启动检索或研究，不要使用固定套话。"
    )


RESEARCH_TURN_PROMPTS = _ResearchTurnPrompts()
