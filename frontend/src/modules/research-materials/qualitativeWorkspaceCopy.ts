import type { AppLocale } from '../../i18n/appLocale'
import type { ComparisonFindingKind, MemoTargetKind } from './researchAnalysisModel'

// Method presets, source text, case attributes, and researcher decisions come
// from the project. Only the surrounding controls belong to the interface.
const zh = {
  workspace: '社会学质性分析工作区',
  method: '方法取向',
  tabs: '质性分析对象',
  themes: '主题与备忘',
  cases: '个案档案',
  matrix: '个案 × 主题矩阵',
  pending: {
    region: '待确认主题',
    title: 'Agent 主题候选 · 待确认',
    reason: '确认依据',
    reasonFor: (label: string) => `主题确认依据：${label}`,
    confirm: '确认主题',
  },
  theme: {
    create: '建立主题',
    confirmed: '研究者确认 · 主题',
    counts: (sources: number, codes: number) => `${sources} 处原文 · ${codes} 个代码`,
    label: '主题名称',
    concept: '中心组织概念',
    codes: '关联代码',
    evidence: '主题原文',
    save: '保存主题',
  },
  memo: {
    create: '挂接备忘',
    memo: '备忘',
    choose: '选择备忘',
    target: '挂接对象',
    targets: {
      project: '项目', material: '材料', source: '原文', code: '代码',
      case: '个案', comparison: '案例比较', draft: '草稿',
    } satisfies Record<MemoTargetKind, string>,
    reference: '对象引用',
    evidence: '备忘原文',
    save: '保存挂接',
  },
  evidenceCount: (sources: number, memos: number) => `${sources} 处原文 · ${memos} 则备忘`,
  profile: {
    create: '建立个案档案',
    rule: '个案引用只接收上游稳定标识，本工作区不从显示名称推断身份。',
    reference: '个案引用',
    label: '显示名称',
    attribute: '属性名称',
    value: '属性值',
    summary: '个案摘要',
    evidence: '原文证据',
    sourceLabel: (quote: string) => `个案原文：${quote}`,
    memos: '关联备忘',
    memoLabel: (title: string) => `个案备忘：${title}`,
    save: '保存个案档案',
  },
  cell: {
    region: '个案主题矩阵',
    add: '补充矩阵单元',
    header: '个案',
    empty: '尚未分析',
    profile: '矩阵个案',
    chooseCase: '选择个案',
    subject: '矩阵代码或主题',
    chooseSubject: '选择代码或主题',
    summary: '矩阵摘要',
    evidence: '原文',
    memos: '备忘',
    findings: '判断',
    labels: {
      support: '支持', counterexample: '反例', contradict: '矛盾',
      competing_explanation: '竞争解释', evidence_gap: '缺口',
    } satisfies Record<ComparisonFindingKind, string>,
    save: '保存矩阵单元',
  },
  failures: {
    method: '方法取向未保存。',
    confirm: '主题确认未保存。',
    theme: '分析主题未保存。',
    memo: '备忘挂接未保存。',
    profile: '个案档案未保存。',
    matrix: '比较矩阵单元未保存。',
  },
}

export type QualitativeWorkspaceCopy = typeof zh

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

const en: QualitativeWorkspaceCopy = {
  workspace: 'Qualitative analysis workspace',
  method: 'Research method',
  tabs: 'Qualitative analysis views',
  themes: 'Themes and memos',
  cases: 'Case profiles',
  matrix: 'Case × theme matrix',
  pending: {
    region: 'Themes awaiting review',
    title: 'Agent theme suggestions · Awaiting review',
    reason: 'Reason for confirmation',
    reasonFor: (label) => `Reason to confirm theme: ${label}`,
    confirm: 'Confirm theme',
  },
  theme: {
    create: 'Create theme',
    confirmed: 'Researcher-confirmed theme',
    counts: (sources, codes) => `${count(sources, 'passage')} · ${count(codes, 'code')}`,
    label: 'Theme name',
    concept: 'Central organizing concept',
    codes: 'Linked codes',
    evidence: 'Theme evidence',
    save: 'Save theme',
  },
  memo: {
    create: 'Link memo',
    memo: 'Memo',
    choose: 'Choose a memo',
    target: 'Link to',
    targets: {
      project: 'Project', material: 'Material', source: 'Source', code: 'Code',
      case: 'Case', comparison: 'Case comparison', draft: 'Draft',
    },
    reference: 'Target reference',
    evidence: 'Memo evidence',
    save: 'Save link',
  },
  evidenceCount: (sources, memos) => `${count(sources, 'passage')} · ${count(memos, 'memo')}`,
  profile: {
    create: 'Create case profile',
    rule: 'Use the stable case ID from the source. The display name does not identify the case.',
    reference: 'Case reference',
    label: 'Display name',
    attribute: 'Attribute name',
    value: 'Attribute value',
    summary: 'Case summary',
    evidence: 'Source evidence',
    sourceLabel: (quote) => `Case evidence: ${quote}`,
    memos: 'Linked memos',
    memoLabel: (title) => `Case memo: ${title}`,
    save: 'Save case profile',
  },
  cell: {
    region: 'Case and theme matrix',
    add: 'Add matrix cell',
    header: 'Case',
    empty: 'Not analyzed yet',
    profile: 'Matrix case',
    chooseCase: 'Choose a case',
    subject: 'Matrix code or theme',
    chooseSubject: 'Choose a code or theme',
    summary: 'Matrix summary',
    evidence: 'Source passages',
    memos: 'Memos',
    findings: 'Findings',
    labels: {
      support: 'Support', counterexample: 'Counterexample', contradict: 'Contradiction',
      competing_explanation: 'Competing explanation', evidence_gap: 'Evidence gap',
    },
    save: 'Save matrix cell',
  },
  failures: {
    method: 'The research method could not be saved.',
    confirm: 'The theme confirmation could not be saved.',
    theme: 'The theme could not be saved.',
    memo: 'The memo link could not be saved.',
    profile: 'The case profile could not be saved.',
    matrix: 'The matrix cell could not be saved.',
  },
}

const byLocale = { 'zh-CN': zh, 'en-US': en } satisfies Record<AppLocale, QualitativeWorkspaceCopy>

export function getQualitativeWorkspaceCopy(locale: AppLocale) {
  return byLocale[locale]
}
