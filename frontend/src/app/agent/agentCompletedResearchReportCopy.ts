import type { AppLocale } from '../../i18n/appLocale'
import { formatElapsed } from '../../modules/research-agent'

const zh = {
  region: '研究结论',
  eyebrow: '研究完成',
  heading: '已经整理好一份带证据的结论',
  time: (seconds: number) => `用时 ${formatElapsed(seconds)}`,
  completed: '研究已完成',
  missingConclusion: '这一轮没有产生可摘录的结论，完整回答见上方正文。',
  knowledgeCount: (count: number) => `知识库 ${count} 条`,
  webCount: (count: number) => `网页资料 ${count} 条`,
  toolsComplete: '工具调用已完成',
  showTools: '查看工具调用',
  hideTools: '收起工具调用',
  exportHint: '这一轮的问答连同全部引用，可以直接导出成一份带来源的研究报告。',
  exportWord: '下载 Word',
  generatingWord: '正在生成 Word…',
  exportPdf: '下载 PDF',
  generatingPdf: '正在生成 PDF…',
  continueResearch: '继续形成研究',
  preparingResearch: '正在整理研究起点…',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    region: 'Research conclusion',
    eyebrow: 'Research complete',
    heading: 'Your research findings are ready',
    time: (seconds: number) => {
      const total = Math.max(0, Math.round(seconds))
      return total < 60 ? `Elapsed: ${total} sec` : `Elapsed: ${Math.floor(total / 60)} min ${total % 60} sec`
    },
    completed: 'Research complete',
    missingConclusion: 'No summary was available for this turn. See the full answer above.',
    knowledgeCount: (count: number) => `Knowledge base: ${count}`,
    webCount: (count: number) => `Web sources: ${count}`,
    toolsComplete: 'Tool calls complete',
    showTools: 'Show tool calls',
    hideTools: 'Hide tool calls',
    exportHint: 'Export the question, answer and all citations as a research report.',
    exportWord: 'Download Word',
    generatingWord: 'Generating Word…',
    exportPdf: 'Download PDF',
    generatingPdf: 'Generating PDF…',
    continueResearch: 'Continue research',
    preparingResearch: 'Preparing your research starting point…',
  },
} satisfies Record<AppLocale, typeof zh>

export function getCompletedResearchReportCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
