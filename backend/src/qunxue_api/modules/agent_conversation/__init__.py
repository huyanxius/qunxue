"""Knowledge-first conversational Agent domain and application service."""

from qunxue_api.modules.agent_conversation.domain import (
    LEGACY_TEACHING_PROMPT_PREFIX,
    AgentCitation,
    AgentMaterialAttachment,
    AgentMessage,
    AgentPromptManifest,
    AgentRun,
    AgentTheoryPlanPresentation,
    AgentTurn,
    Conversation,
    IdempotentTurn,
    UserConversation,
    user_question_without_discussion_excerpt,
)
from qunxue_api.modules.agent_conversation.errors import (
    AgentConversationError,
    AgentInterrupted,
    ConversationNotFound,
    ConversationTaskBindingConflict,
    ResearchMaterialCitationUnavailable,
    RunAlreadyActive,
)
from qunxue_api.modules.agent_conversation.ports import (
    AgentEvidence,
    AgentRelease,
    AgentResearchEvent,
    AgentRunResult,
    AgentRuntimeIdentity,
    AgentToolContext,
    AgentToolEvent,
    SubjectAgentRunner,
)
from qunxue_api.modules.agent_conversation.research_map import (
    aggregate_research_map,
    apply_research_map_patch,
    empty_research_map,
    normalize_research_map_patch,
    patches_from_tool_summary,
)
from qunxue_api.modules.agent_conversation.service import ConversationService

from .canvas_editing import CanvasEditConflict, apply_canvas_edits, prepare_canvas_edit

__all__ = [
    "LEGACY_TEACHING_PROMPT_PREFIX",
    "CanvasEditConflict",
    "apply_canvas_edits",
    "prepare_canvas_edit",
    "AgentCitation",
    "AgentMaterialAttachment",
    "AgentEvidence",
    "AgentRelease",
    "AgentRuntimeIdentity",
    "AgentRunResult",
    "AgentResearchEvent",
    "AgentToolContext",
    "AgentToolEvent",
    "AgentConversationError",
    "AgentInterrupted",
    "ConversationTaskBindingConflict",
    "AgentMessage",
    "AgentPromptManifest",
    "AgentRun",
    "AgentTheoryPlanPresentation",
    "AgentTurn",
    "Conversation",
    "ConversationNotFound",
    "ConversationService",
    "IdempotentTurn",
    "ResearchMaterialCitationUnavailable",
    "RunAlreadyActive",
    "UserConversation",
    "SubjectAgentRunner",
    "aggregate_research_map",
    "apply_research_map_patch",
    "empty_research_map",
    "normalize_research_map_patch",
    "user_question_without_discussion_excerpt",
    "patches_from_tool_summary",
]
