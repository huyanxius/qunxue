import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  article: (target: string) => `${target}修改建议`,
  createTitle: (count: number) => `正式研究框架草稿 · ${count}/12 个章节`,
  kind: { create: 'Agent 建议 · 创建草稿', revise_section: 'Agent 建议 · 局部修改' },
  status: { pending: '等待决定', accepted: '已接受', rejected: '已拒绝', aborted: '生成已中止' },
  before: '修改前',
  after: '建议稿',
  noBefore: '新建内容，无既有正文。',
  knowledge: '知识',
  model: '模型',
  run: '运行',
  release: (id: string) => `知识版本 ${id}`,
  unrecordedModel: '旧建议未保留模型标识',
  runId: (id: string) => `运行 ${id}`,
  rejectionReason: '拒绝理由（必填，将写入审阅记录）',
  reject: '拒绝建议',
  accept: '接受建议',
  error: { reasonRequired: '请填写拒绝理由。', unknown: '处理建议失败，请重试。' },
  result: {
    pending: '',
    accepted: '建议已接受，正式文档已生成新版本。',
    rejected: '建议已拒绝，正式文档没有被修改。',
    aborted: '本次生成未完成，正式文档没有被修改。',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    article: (target: string) => `Proposed changes to ${target}`,
    createTitle: (count: number) => `Research framework draft · ${count}/12 sections`,
    kind: { create: 'Agent suggestion · Create draft', revise_section: 'Agent suggestion · Section revision' },
    status: { pending: 'Awaiting decision', accepted: 'Accepted', rejected: 'Rejected', aborted: 'Generation interrupted' },
    before: 'Before',
    after: 'Proposed draft',
    noBefore: 'New content; no previous text.',
    knowledge: 'Knowledge',
    model: 'Model',
    run: 'Run',
    release: (id: string) => `Knowledge release ${id}`,
    unrecordedModel: 'No model identifier was recorded for this suggestion',
    runId: (id: string) => `Run ${id}`,
    rejectionReason: 'Rejection reason (required, saved in the review record)',
    reject: 'Reject suggestion',
    accept: 'Accept suggestion',
    error: { reasonRequired: 'Enter a rejection reason.', unknown: 'Could not process the suggestion. Try again.' },
    result: {
      pending: '',
      accepted: 'Suggestion accepted. A new version of the formal document was created.',
      rejected: 'Suggestion rejected. The formal document was not changed.',
      aborted: 'Generation did not finish. The formal document was not changed.',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5ProposalReviewCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
