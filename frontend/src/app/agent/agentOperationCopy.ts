type BilingualOperationMessage = readonly [zh: string, en: string]

// Keep the page's existing text selector and effect dependencies for these messages.
export const agentOperationCopy = {
  projectsUnavailable: ['项目列表暂时无法加载', 'Projects are unavailable'],
  recoveryUnfinished: ['这轮回答未完成，可以从保存的位置重试。', 'This answer did not finish. Retry from the saved state.'],
  conversationUnavailable: ['这段对话暂时无法打开。你可以从一个新问题继续。', 'This conversation cannot be opened right now. You can continue with a new question.'],
  historyUnavailable: ['对话记录暂时无法加载，但你仍然可以开始新对话。', 'Conversation history is unavailable, but you can still start a new conversation.'],
  projectDeleteBusy: ['请先结束当前回答或材料上传，再删除项目', 'Finish the current answer or upload before deleting this project'],
  pauseUnconfirmed: ['暂停未被服务端确认，请重试暂停。', 'The server has not confirmed the pause. Try again.'],
} as const satisfies Record<string, BilingualOperationMessage>
