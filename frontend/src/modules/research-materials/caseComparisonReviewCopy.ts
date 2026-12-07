import type { AppLocale } from '../../i18n/appLocale'
import type { ComparisonFindingKind } from './researchAnalysisModel'

const zh = {
  region: '案例比较',
  awaitingReview: '待你判断的比较',
  confirmedGroup: '已确认的比较',
  candidateArticle: (title: string) => `案例比较候选：${title}`,
  confirmedArticle: (title: string) => `已确认案例比较：${title}`,
  agentPending: 'Agent 建议 · 待确认',
  confirmed: '研究者确认 · 案例比较',
  findings: {
    support: '支持证据',
    counterexample: '反例',
    contradict: '矛盾材料',
    competing_explanation: '竞争解释',
    evidence_gap: '证据缺口',
  } satisfies Record<ComparisonFindingKind, string>,
  nextActions: '下一步行动',
  nextSteps: {
    interview: '访谈',
    observation: '观察',
    material_collection: '补充材料',
    research_question: '修订研究问题',
  },
  theory: '理论含义',
  rationale: '判断依据',
  rationaleInput: '案例比较判断依据',
  reject: '拒绝案例比较',
  confirm: '确认案例比较',
  failed: '案例比较判断未保存。',
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    region: 'Case comparisons',
    awaitingReview: 'Comparisons awaiting review',
    confirmedGroup: 'Confirmed comparisons',
    candidateArticle: (title) => `Case comparison awaiting review: ${title}`,
    confirmedArticle: (title) => `Confirmed case comparison: ${title}`,
    agentPending: 'Agent suggestion · Awaiting review',
    confirmed: 'Confirmed by the researcher · Case comparison',
    findings: {
      support: 'Supporting evidence',
      counterexample: 'Counterexamples',
      contradict: 'Contradictory material',
      competing_explanation: 'Competing explanations',
      evidence_gap: 'Evidence gaps',
    },
    nextActions: 'Next actions',
    nextSteps: {
      interview: 'Interview',
      observation: 'Observation',
      material_collection: 'Collect more material',
      research_question: 'Revise the research question',
    },
    theory: 'Theoretical implications',
    rationale: 'Decision rationale',
    rationaleInput: 'Reason for the case comparison decision',
    reject: 'Reject case comparison',
    confirm: 'Confirm case comparison',
    failed: 'Case comparison decision could not be saved.',
  },
} satisfies Record<AppLocale, typeof zh>

export type CaseComparisonReviewCopy = typeof zh

export function getCaseComparisonReviewCopy(locale: AppLocale): CaseComparisonReviewCopy {
  return byLocale[locale]
}

export function comparisonNextStepLabel(copy: CaseComparisonReviewCopy, kind: string): string {
  return Object.hasOwn(copy.nextSteps, kind)
    ? copy.nextSteps[kind as keyof CaseComparisonReviewCopy['nextSteps']]
    : kind
}
