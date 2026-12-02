type BilingualEvidenceLabel = readonly [zh: string, en: string]

// Localize labels in the Agent evidence and activity drawer; keep source data verbatim.
export const agentEvidenceCopy = {
  currentActivity: ['当前活动', 'Current activity'],
  activityRunning: ['进行中', 'In progress'],
  activityFailed: ['失败', 'Failed'],
  activityCompleted: ['已完成', 'Completed'],
  noActivityDetail: ['本步骤没有返回额外说明。', 'This step returned no additional details.'],
  currentEvidence: ['当前证据', 'Current evidence'],
  materialDeleted: ['这份研究材料已删除，原文不再可访问。', 'This research material was deleted and its source text is no longer available.'],
  excerptUnavailable: ['本轮 Agent 没有返回可展开的证据摘录。', 'The Agent returned no expandable evidence excerpt for this turn.'],
  openCourseSource: ['打开课程原文', 'Open course source'],
  openSourceLocation: ['打开原文位置', 'Open source location'],
  openKnowledgeEntry: ['打开知识条目', 'Open knowledge entry'],
  openKnowledgeGraph: ['在知识图谱中查看', 'View in knowledge graph'],
  knowledgeReleaseUnconfirmed: ['当前回合的知识版本尚未确认，暂不提供跳转。', 'The knowledge release for this turn is not confirmed, so navigation is unavailable.'],
  openWebPage: ['打开网页', 'Open web page'],
} as const satisfies Record<string, BilingualEvidenceLabel>
