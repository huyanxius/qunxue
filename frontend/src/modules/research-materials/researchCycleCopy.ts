import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  title: '证据缺口与下一轮材料',
  description: '从已确认分析和理论判断回到材料选择',
  version: (n: number) => `循环 v${n}`,
  destination: { material_screening: '材料筛选', sampling: '下一轮取样' },
  priority: { high: '高优先级', medium: '中优先级', low: '低优先级' },
  source: { analysis: '分析', theory: '理论判断' },
  basis: '依据：',
  plan: (n: number) => `理论计划 v${n}`,
  empty: '当前已确认分析没有形成新的材料缺口。',
  coverage: (n: number) => `报告覆盖提示（${n}）`,
  purpose: '只提示报告覆盖，不影响理论或方法判断。',
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    title: 'Evidence gaps and next materials',
    description: 'Use confirmed findings and theory decisions to plan what to collect next.',
    version: (n) => `Cycle v${n}`,
    destination: { material_screening: 'Screen materials', sampling: 'Next round of sampling' },
    priority: { high: 'High priority', medium: 'Medium priority', low: 'Low priority' },
    source: { analysis: 'Analysis', theory: 'Theory decision' },
    basis: 'Based on: ',
    plan: (n) => `Theory plan v${n}`,
    empty: 'No new material gaps in the confirmed analysis.',
    coverage: (n) => `Reporting coverage (${n})`,
    purpose: 'These reporting reminders do not affect theory or method decisions.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchCycleCopy(locale: AppLocale) {
  return byLocale[locale]
}

// New service codes must stay visible, without guessing a destination or priority.
export function cycleLabel(labels: Record<string, string>, code: string) {
  return Object.hasOwn(labels, code) ? labels[code] : code
}
