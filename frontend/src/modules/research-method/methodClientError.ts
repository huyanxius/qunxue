export const defaultMethodClientErrors = {
  prerequisites: '请先确认研究框架与理论方案。',
  requestFailed: '方法计划请求失败。',
  emptyResult: '方法计划请求无返回。',
  invalidVersions: '方法计划版本列表无返回。',
  loadFailed: '方法计划加载失败。',
  createFailed: '方法计划创建失败。',
  saveFailed: '方法计划保存失败。',
  actionFailed: '方法计划操作失败。',
}

export type MethodClientIssue = keyof typeof defaultMethodClientErrors

/** Only messages produced by this frontend module receive an interface translation. */
export class MethodClientError extends Error {
  readonly issue: MethodClientIssue

  constructor(issue: MethodClientIssue) {
    super(defaultMethodClientErrors[issue])
    this.issue = issue
  }
}
