import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  activity: {
    fullDetail: '查看完整工具返回',
    status: {
      interrupted: '已中断',
      inProgress: '进行中',
      failed: '失败',
      completedAria: '已完成',
      completedLabel: '完成',
    },
  },
  panel: {
    title: '研究面板',
    basis: '依据',
    back: '返回对话',
  },
  basis: {
    empty: {
      title: '选择一条来源',
      body: '选择一条来源后，这里会显示它的依据。',
    },
  },
  sections: {
    workflow: {
      running: '进行中',
      title: '工作流程',
      empty: 'Agent 开始检索后，这里按步骤记录它做了什么。',
    },
    knowledge: {
      title: '知识库',
      empty: '这次回答还没有引用知识库条目。',
    },
    web: {
      title: '网页',
      empty: '这次回答还没有读取网页。',
    },
    materials: {
      title: '用户文件',
      empty: '这次回答还没有引用你选择的文件。',
    },
  },
  elapsed: {
    seconds: (seconds: number) => `用时 ${seconds} 秒`,
    minutes: (minutes: number, rest: number) => `用时 ${minutes} 分 ${rest} 秒`,
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    activity: {
      fullDetail: 'View full tool output',
      status: {
        interrupted: 'Interrupted',
        inProgress: 'In progress',
        failed: 'Failed',
        completedAria: 'Completed',
        completedLabel: 'Completed',
      },
    },
    panel: {
      title: 'Research panel',
      basis: 'Basis',
      back: 'Back to conversation',
    },
    basis: {
      empty: {
        title: 'Select a source',
        body: 'Select a source to inspect its basis here.',
      },
    },
    sections: {
      workflow: {
        running: 'Running',
        title: 'Workflow',
        empty: 'Steps appear here once the Agent starts retrieving.',
      },
      knowledge: {
        title: 'Knowledge base',
        empty: 'No knowledge entries cited yet.',
      },
      web: {
        title: 'Web pages',
        empty: 'No web pages read yet.',
      },
      materials: {
        title: 'Your files',
        empty: 'This answer has not cited your selected files yet.',
      },
    },
    elapsed: {
      seconds: (seconds: number) => `${seconds}s`,
      minutes: (minutes: number, rest: number) => `${minutes}m ${rest}s`,
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchContextRailCopy(locale: AppLocale) {
  return copyByLocale[locale]
}

export function formatResearchContextElapsed(seconds: number, locale: AppLocale) {
  const { elapsed } = getResearchContextRailCopy(locale)
  if (seconds < 60) return elapsed.seconds(seconds)
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return elapsed.minutes(minutes, rest)
}
