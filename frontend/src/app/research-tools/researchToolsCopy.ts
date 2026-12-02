import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  title: '研究工具',
  region: '研究工具列表',
  open: (title: string) => '打开' + title,
  cards: {
    qualitativeCoding: { title: '质性编码', description: '标记原文，建立编码与主题' },
    dataCleaning: { title: '数据清洗', description: '处理缺失、重复与异常' },
    surveyAnalysis: { title: '问卷分析', description: '暂未开放' },
    interviewNotes: { title: '访谈整理', description: '转写、分段并整理访谈' },
  },
}

export type ResearchToolId = keyof typeof zh.cards

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    title: 'Research tools',
    region: 'Research tools list',
    open: (title: string) => 'Open ' + title,
    cards: {
      qualitativeCoding: { title: 'Qualitative coding', description: 'Mark excerpts and build codes and themes' },
      dataCleaning: { title: 'Data cleaning', description: 'Handle missing values, duplicates, and anomalies' },
      surveyAnalysis: { title: 'Survey analysis', description: 'Not yet available' },
      interviewNotes: { title: 'Interview notes', description: 'Transcribe, segment, and organize interviews' },
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchToolsCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
