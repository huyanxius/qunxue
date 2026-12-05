import type { AppLocale } from '../../i18n/appLocale'
import type { AnalysisAnnotation } from './researchAnalysisModel'
import { formatMaterialLocator } from './researchMaterialsModel'

type AnnotationLocator = AnalysisAnnotation['locator']

const zh = {
  panel: {
    region: '分析',
    eyebrow: '质性分析工作台',
    heading: '从原文证据到社会学解释',
    summary: (annotations: number, codes: number, memos: number) => `${annotations} 条片段标记 · ${codes} 个编码 · ${memos} 条备忘`,
    emptySummary: '在材料里标出的片段会收拢到这里，做成编码、主题和案例比较。',
    loading: '正在加载分析记录',
    unavailable: '质性分析记录暂时无法加载。',
  },
  workspace: {
    region: '质性分析',
    records: '分析记录',
    counts: (annotations: number, codes: number, memos: number, comparisons: number) => `${annotations} 处标记 · ${codes} 个编码 · ${memos} 则备忘 · ${comparisons} 组比较`,
    scope: '分析范围',
    thisMaterial: '当前材料',
    wholeProject: '全部研究',
    actions: '分析动作',
    evidence: '原文标记',
    reflection: '研究者反思',
    emptyEvidence: '先在材料原文中拖选关键片段。原文证据会在这里逐步形成编码、分析备忘、主题与案例比较。',
    locator: (locator: AnnotationLocator) => formatMaterialLocator({
      page: locator.page,
      headingPath: locator.section_path,
      paragraph: locator.paragraph,
      lineStart: locator.line_start,
      lineEnd: locator.line_end,
      charStart: locator.char_start,
      charEnd: locator.char_end,
    }),
  },
  code: {
    open: '建立编码',
    evidence: '关联原文标记',
    name: '编码名称',
    definition: '编码定义',
    rationale: '建立依据',
    save: '保存编码',
    saved: '编码已保存。',
    failed: '编码未保存。',
  },
  memo: {
    open: '写分析备忘',
    evidence: '关联原文标记（可选）',
    codes: '关联编码（可选）',
    title: '备忘标题',
    kind: '备忘类型',
    content: '备忘内容',
    save: '保存备忘',
    saved: '分析备忘已保存。',
    failed: '分析备忘未保存。',
  },
  cancel: '取消',
  saving: '正在保存',
}

function count(total: number, singular: string, plural = `${singular}s`): string {
  return `${total} ${total === 1 ? singular : plural}`
}

function formatAnnotationLocatorEn(locator: AnnotationLocator): string {
  const { page, section_path, paragraph, line_start, line_end, char_start, char_end } = locator
  return [
    page !== null ? `Page ${page}` : '',
    section_path.join(' / '),
    paragraph !== null ? `Paragraph ${paragraph}` : '',
    line_start !== null ? line_end !== null && line_end !== line_start ? `Lines ${line_start}–${line_end}` : `Line ${line_start}` : '',
    char_start !== null ? char_end !== null ? `Characters ${char_start}–${char_end}` : `Character ${char_start}` : '',
  ].filter(Boolean).join(' · ') || 'Source location not provided'
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    panel: {
      region: 'Analysis',
      eyebrow: 'Qualitative analysis workspace',
      heading: 'From source evidence to sociological interpretation',
      summary: (annotations, codes, memos) => [count(annotations, 'annotation'), count(codes, 'code'), count(memos, 'memo')].join(' · '),
      emptySummary: 'Use the passages you marked in your materials to build codes, themes and case comparisons.',
      loading: 'Loading analysis records',
      unavailable: 'Analysis records could not be loaded.',
    },
    workspace: {
      region: 'Qualitative analysis',
      records: 'Analysis records',
      counts: (annotations, codes, memos, comparisons) => [count(annotations, 'annotation'), count(codes, 'code'), count(memos, 'memo'), count(comparisons, 'comparison')].join(' · '),
      scope: 'Analysis scope',
      thisMaterial: 'Current material',
      wholeProject: 'Whole project',
      actions: 'Analysis actions',
      evidence: 'Source annotations',
      reflection: 'Researcher reflection',
      emptyEvidence: 'Start by marking a key passage in the original material. You can use that evidence in codes, memos, themes and case comparisons.',
      locator: formatAnnotationLocatorEn,
    },
    code: {
      open: 'Create code',
      evidence: 'Link source annotations',
      name: 'Code name',
      definition: 'Code definition',
      rationale: 'Rationale',
      save: 'Save code',
      saved: 'Code saved.',
      failed: 'Code could not be saved.',
    },
    memo: {
      open: 'Write analysis memo',
      evidence: 'Link source annotations (optional)',
      codes: 'Link codes (optional)',
      title: 'Memo title',
      kind: 'Memo type',
      content: 'Memo content',
      save: 'Save memo',
      saved: 'Analysis memo saved.',
      failed: 'Analysis memo could not be saved.',
    },
    cancel: 'Cancel',
    saving: 'Saving',
  },
} satisfies Record<AppLocale, typeof zh>

export function getManualAnalysisCopy(locale: AppLocale) {
  return byLocale[locale]
}

// The generated-data boundary labels app-owned fallbacks. Do not infer them
// by comparing text: a supplied detail can be identical to the fallback.
export function getManualAnalysisFailure(error: unknown, fallback: string): string {
  return error instanceof Error && !('usesFallback' in error && error.usesFallback === true)
    ? error.message
    : fallback
}
