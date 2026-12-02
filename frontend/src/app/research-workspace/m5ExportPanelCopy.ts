import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  kicker: '完整研究成果包',
  heading: '导出与交付',
  description: 'Markdown 便于审阅与归档；JSON 保留章节、证据、决策、版本与来源结构。',
  download: { markdown: '下载 Markdown', json: '下载 JSON' },
  downloaded: { markdown: 'Markdown 成果包已下载。', json: 'JSON 成果包已下载。' },
  waiting: '研究完成并通过门禁后，才会生成可审查的成果包。',
  ready: '成果包已就绪。',
  failed: '成果包导出失败，请重试。',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    kicker: 'Complete research package',
    heading: 'Export and delivery',
    description: 'Use Markdown for review and archiving. JSON preserves sections, evidence, decisions, versions, and sources.',
    download: { markdown: 'Download Markdown', json: 'Download JSON' },
    downloaded: { markdown: 'Markdown package downloaded.', json: 'JSON package downloaded.' },
    waiting: 'Complete the research and pass the required checks to export the package.',
    ready: 'The export package is ready.',
    failed: 'Could not export the research package. Try again.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5ExportPanelCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
