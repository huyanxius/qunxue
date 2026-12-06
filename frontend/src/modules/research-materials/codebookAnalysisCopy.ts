import type { AppLocale } from '../../i18n/appLocale'
import type { CodebookLifecycle } from './researchAnalysisModel'

type LifecycleChange = Exclude<CodebookLifecycle, 'active'>

const zh = {
  title: '代码本',
  incomplete: '边界待补全',
  empty: '确认编码后，代码本会在这里形成。',
  inclusion: '纳入',
  exclusion: '排除',
  examples: '例证',
  ruleSeparator: '；',
  exampleCount: (positive: number, negative: number) => `${positive} 个正例 · ${negative} 个反例`,
  complete: '补全代码本',
  revise: '修订边界',
  editLabel: (hasEntry: boolean, label: string) => `${hasEntry ? '修订' : '补全'}代码本：${label}`,
  formLabel: (label: string) => `编辑代码本：${label}`,
  inclusionRules: '纳入规则',
  exclusionRules: '排除规则',
  onePerLine: '每行一条',
  parent: '上位代码',
  noParent: '无',
  positive: '正例',
  negative: '反例',
  positiveExample: (quote: string) => `正例：${quote}`,
  negativeExample: (quote: string) => `反例：${quote}`,
  cancel: '取消',
  boundary: { save: '保存代码本边界', saved: '代码本边界已保存。', failed: '代码本边界未保存。' },
  lifecycle: {
    edit: '合并、拆分或停用',
    form: '变更代码生命周期',
    select: '代码状态',
    related: '关联代码',
    reason: '变更依据',
    save: '保存状态',
    saved: '代码本状态已更新。',
    failed: '代码本状态未保存。',
    action: { merged: '合并', split: '拆分', retired: '停用' } satisfies Record<LifecycleChange, string>,
    state: { active: '使用中', merged: '已合并', split: '已拆分', retired: '已停用' } satisfies Record<CodebookLifecycle, string>,
  },
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    title: 'Codebook',
    incomplete: 'Rules not set',
    empty: 'Confirmed codes will appear here.',
    inclusion: 'Inclusion',
    exclusion: 'Exclusion',
    examples: 'Examples',
    ruleSeparator: '; ',
    exampleCount: (positive, negative) => `${positive} positive ${positive === 1 ? 'example' : 'examples'} · ${negative} negative ${negative === 1 ? 'example' : 'examples'}`,
    complete: 'Complete entry',
    revise: 'Edit rules',
    editLabel: (hasEntry, label) => `${hasEntry ? 'Revise' : 'Complete'} codebook entry: ${label}`,
    formLabel: (label) => `Edit codebook entry: ${label}`,
    inclusionRules: 'Inclusion rules',
    exclusionRules: 'Exclusion rules',
    onePerLine: 'One per line',
    parent: 'Parent code',
    noParent: 'None',
    positive: 'Positive examples',
    negative: 'Negative examples',
    positiveExample: (quote) => `Positive example: ${quote}`,
    negativeExample: (quote) => `Negative example: ${quote}`,
    cancel: 'Cancel',
    boundary: { save: 'Save codebook rules', saved: 'Codebook rules saved.', failed: 'Codebook rules could not be saved.' },
    lifecycle: {
      edit: 'Merge, split or retire',
      form: 'Change code lifecycle',
      select: 'Code status',
      related: 'Related codes',
      reason: 'Reason for change',
      save: 'Save status',
      saved: 'Codebook status updated.',
      failed: 'Codebook status could not be saved.',
      action: { merged: 'Merge', split: 'Split', retired: 'Retire' },
      state: { active: 'Active', merged: 'Merged', split: 'Split', retired: 'Retired' },
    },
  },
} satisfies Record<AppLocale, typeof zh>

export type CodebookAnalysisCopy = typeof zh
export type CodebookWrite = 'boundary' | 'lifecycle'

export function getCodebookAnalysisCopy(locale: AppLocale): CodebookAnalysisCopy {
  return byLocale[locale]
}
