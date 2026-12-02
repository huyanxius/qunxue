import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  kicker: 'M5 · 正式研究框架',
  title: '从已确认方案开始',
  guidance: 'Agent 会提出一份完整草稿。每项建议都需由你接受，正式文档才会改变。',
  generate: '生成研究框架草稿',
  pending: '正在生成草稿',
  retry: '重试原请求',
  succeeded: '草稿已生成，等待你逐条审阅建议。',
  failed: '草稿生成失败，请重试原请求。',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    kicker: 'M5 · Formal research framework',
    title: 'Start from the approved plan',
    guidance: 'Agent will propose a complete draft. The formal document changes only after you accept a suggestion.',
    generate: 'Generate a research framework draft',
    pending: 'Generating draft',
    retry: 'Retry the original request',
    succeeded: 'Draft generated. Review the suggestions before accepting them.',
    failed: 'Could not generate a draft. Retry the original request.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5GenerationCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
