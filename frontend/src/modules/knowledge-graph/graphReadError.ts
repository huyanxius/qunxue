// Existing consumers still receive the same Chinese Error.message. Only the
// workbench localizes these known failures; server text stays untouched.
export const graphReadMessages = {
  wrongRelease: '知识图谱返回了不同发布版本，请重新进入知识库',
  releaseUnavailable: '当前知识发布不可浏览',
  searchUnavailable: '知识搜索暂时不可用',
  entryMissing: '未找到当前发布中的知识条目',
  endpointMissing: '未找到关系端点知识条目',
  structureUnavailable: '知识结构暂时不可用',
  candidateUnavailable: '候选关系暂时不可用',
  relationUnavailable: '知识关系暂时不可用',
}

export class GraphReadError extends Error {
  readonly key: keyof typeof graphReadMessages

  constructor(key: keyof typeof graphReadMessages) {
    super(graphReadMessages[key])
    this.key = key
  }
}
