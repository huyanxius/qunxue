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
    empty: {
      title: '还没有活动',
      body: '当 Agent 需要检索或整理证据时，过程会显示在这里。',
    },
  },
  sources: {
    empty: {
      title: '回答完成后，来源会出现在这里',
      body: '当本次回答绑定知识库来源时，来源会和回答保持对应。',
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
  tabs: {
    region: '研究上下文栏',
    close: '关闭上下文栏',
    agentLabel: '群学 Agent',
    agentText: '自然语言是入口。需要证据时，我会把本次会话的检索过程和来源放在这里。',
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
      empty: {
        title: 'No activity yet',
        body: 'When the Agent retrieves or organizes evidence, the process will appear here.',
      },
    },
    sources: {
      empty: {
        title: 'Sources will appear here when the answer is complete',
        body: 'Knowledge sources stay linked to the answer that used them.',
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
    tabs: {
      region: 'Research context panel',
      close: 'Close context panel',
      agentLabel: 'Qunxue Agent',
      agentText: 'Natural language is the starting point. When evidence is needed, retrieval activity and sources for this conversation appear here.',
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
