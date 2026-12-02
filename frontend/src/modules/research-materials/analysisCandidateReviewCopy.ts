import type { AppLocale } from '../../i18n/appLocale'

import type { AnalysisMemoKind } from './researchAnalysisModel'

const zh = {
  group: '待确认的 Agent 建议',
  heading: '待你判断',
  code: '候选编码',
  memo: '备忘草稿',
  prompt: 'Agent 建议 · 待确认',
  rationale: '判断依据',
  placeholder: '回到原文后，写下你保留或拒绝它的理由',
  confirm: (kind: string) => `确认${kind}`,
  reject: (kind: string) => `拒绝${kind}`,
  confirming: '正在确认',
  rejecting: '正在拒绝',
  failed: '候选判断未保存。',
  confirmedGroup: '已确认分析',
  confirmed: '研究者确认',
  article: (kind: string, title: string) => `${kind}：${title}`,
  memoKinds: {
    descriptive: '描述备忘',
    reflexive: '反思备忘',
    analytic: '分析备忘',
    methodological: '方法备忘',
  } satisfies Record<AnalysisMemoKind, string>,
}

const reviewByLocale = {
  'zh-CN': zh,
  'en-US': {
    group: 'Agent suggestions awaiting review',
    heading: 'Review suggestions',
    code: 'Code suggestion',
    memo: 'Memo draft',
    prompt: 'Agent suggestion · Awaiting review',
    rationale: 'Reason for your decision',
    placeholder: 'Check the original text, then explain why you are keeping or rejecting this suggestion.',
    confirm: (kind: string) => `Confirm ${kind.toLowerCase()}`,
    reject: (kind: string) => `Reject ${kind.toLowerCase()}`,
    confirming: 'Confirming…',
    rejecting: 'Rejecting…',
    failed: 'Your decision could not be saved.',
    confirmedGroup: 'Confirmed analysis',
    confirmed: 'Confirmed by the researcher',
    article: (kind: string, title: string) => `${kind}: ${title}`,
    memoKinds: {
      descriptive: 'Descriptive memo',
      reflexive: 'Reflexive memo',
      analytic: 'Analytic memo',
      methodological: 'Method memo',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getAnalysisCandidateReviewCopy(locale: AppLocale) {
  return reviewByLocale[locale]
}
