import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  region: '本版材料分析依据',
  title: '材料分析依据',
  counts: (codes: number, memos: number, comparisons: number) =>
    `${codes} 个编码 · ${memos} 则备忘 · ${comparisons} 项案例比较`,
  none: '本版尚未纳入已确认的个人材料分析。',
  code: '编码',
  comparison: '案例比较',
  missing: (count: number) => `${count} 处原文已删除，仅保留来源记录`,
  traceable: '原文位置均可追溯',
  version: (version: string) => `依据版本 ${version}`,
}

function countLabel(count: number, singular: string) {
  return `${count} ${singular}${count === 1 ? '' : 's'}`
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    region: 'Analysis basis for this version',
    title: 'Material analysis basis',
    counts: (codes: number, memos: number, comparisons: number) =>
      `${countLabel(codes, 'code')} · ${countLabel(memos, 'memo')} · ${countLabel(comparisons, 'case comparison')}`,
    none: 'This version does not include confirmed analysis of your materials.',
    code: 'Code',
    comparison: 'Case comparison',
    missing: (count: number) => count === 1
      ? '1 original passage was deleted. Only source records remain.'
      : `${count} original passages were deleted. Only source records remain.`,
    traceable: 'All original passages can be traced.',
    version: (version: string) => `Basis version ${version}`,
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5ResearchAnalysisBasisCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
