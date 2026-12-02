import type { AppLocale } from '../../i18n/appLocale'
import type { AnalysisRecordStatus } from './researchAnalysisModel'

type ReviewDecision = Exclude<AnalysisRecordStatus, 'candidate'>
type ReviewKind = 'code' | 'memo' | 'comparison'

type AnalysisReviewOutcome =
  | { kind: ReviewKind; decision: ReviewDecision }
  | { kind: 'theme'; decision: 'confirmed' }

type ReviewCopy = Record<ReviewKind, Record<ReviewDecision, string>> & {
  theme: Record<'confirmed', string>
}

const copyByLocale = {
  'zh-CN': {
    code: { confirmed: '候选编码已确认。', rejected: '候选编码已拒绝。' },
    memo: { confirmed: '备忘草稿已确认。', rejected: '备忘草稿已拒绝。' },
    comparison: { confirmed: '案例比较已确认。', rejected: '案例比较已拒绝。' },
    theme: { confirmed: '候选主题已确认。' },
  },
  'en-US': {
    code: { confirmed: 'Code suggestion confirmed.', rejected: 'Code suggestion rejected.' },
    memo: { confirmed: 'Memo draft confirmed.', rejected: 'Memo draft rejected.' },
    comparison: { confirmed: 'Case comparison confirmed.', rejected: 'Case comparison rejected.' },
    theme: { confirmed: 'Theme suggestion confirmed.' },
  },
} satisfies Record<AppLocale, ReviewCopy>

export function getAnalysisPanelReviewFeedback(locale: AppLocale, outcome: AnalysisReviewOutcome) {
  const copy = copyByLocale[locale]
  if (outcome.kind === 'theme') return copy.theme[outcome.decision]
  return copy[outcome.kind][outcome.decision]
}

export type { AnalysisReviewOutcome }
