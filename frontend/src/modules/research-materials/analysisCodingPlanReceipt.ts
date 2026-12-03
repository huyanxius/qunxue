import type { AppLocale } from '../../i18n/appLocale'
import type { AnalysisCodingPlan } from './researchAnalysisModel'

export type CodingPlanReceiptAction = 'decision' | 'revoke'

export type CodingPlanReceipt =
  | { status: 'applied' | 'rejected' | 'revoked' }
  | { status: 'partially_applied'; applied: number; total: number; rejectedItemNumbers: readonly number[] }

export function codingPlanReceipt(
  action: CodingPlanReceiptAction,
  { status, items }: Pick<AnalysisCodingPlan, 'status' | 'items'>,
): CodingPlanReceipt | null {
  if (action === 'revoke') return status === 'revoked' ? { status } : null
  if (status === 'applied' || status === 'rejected') return { status }
  if (status !== 'partially_applied') return null

  const applied = items.filter((item) => item.status === 'applied').length
  // Number the saved items in the same order the plan showed during review.
  const rejectedItemNumbers = items.flatMap((item, index) => item.status === 'rejected' ? [index + 1] : [])
  if (!applied || !rejectedItemNumbers.length || applied + rejectedItemNumbers.length !== items.length) return null
  return { status, applied, total: items.length, rejectedItemNumbers }
}

type PartialReceipt = Extract<CodingPlanReceipt, { status: 'partially_applied' }>
type CodingPlanReceiptCopy = Record<'applied' | 'rejected' | 'revoked', string> & {
  partially_applied: (details: PartialReceipt) => string
}

const copyByLocale = {
  'zh-CN': {
    applied: '编码计划已应用，原文标记已回写。',
    rejected: '编码计划已全部拒绝，未新增原文标记。',
    revoked: '编码计划已撤销，既有代码保留。',
    partially_applied: ({ applied, total, rejectedItemNumbers }: PartialReceipt) =>
      '已应用 ' + applied + '/' + total + ' 项。第 ' + rejectedItemNumbers.join('、') + ' 项已拒绝，未添加原文标记。',
  },
  'en-US': {
    applied: 'Coding plan applied. Source annotations added.',
    rejected: 'Coding plan rejected. No source annotations were added.',
    revoked: 'Coding plan revoked. Existing codes were kept.',
    partially_applied: ({ applied, total, rejectedItemNumbers }: PartialReceipt) =>
      'Applied ' + applied + ' of ' + total + ' items. Rejected and not marked in the source: ' +
      (rejectedItemNumbers.length === 1 ? 'item ' : 'items ') + rejectedItemNumbers.join(', ') + '.',
  },
} satisfies Record<AppLocale, CodingPlanReceiptCopy>

export function getCodingPlanReceiptCopy(locale: AppLocale, receipt: CodingPlanReceipt) {
  const copy = copyByLocale[locale]
  return receipt.status === 'partially_applied' ? copy.partially_applied(receipt) : copy[receipt.status]
}
