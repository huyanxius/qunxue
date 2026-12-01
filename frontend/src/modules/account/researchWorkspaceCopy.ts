import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  empty: {
    title: '还没有研究任务',
    body: '从一个具体的社会现象开始。研究阶段、依据和下一步会保存在这里。',
    start: '开始第一项研究',
  },
  nextActionPrefix: '下一步：',
  recent: {
    loading: '正在读取最近研究',
    label: '最近研究',
    unavailable: '暂时无法读取最近研究',
    safeToReload: '你的研究内容没有丢失，可以重新请求列表。',
    reloading: '正在重新加载',
    reload: '重新加载研究',
    recentlyUpdated: '最近更新',
    updatedAt: (time: string) => `更新于 ${time}`,
  },
  all: {
    loading: '正在读取研究任务',
    unavailable: '暂时无法读取研究任务',
    safeToRetry: '研究内容仍然保留。重新连接后即可继续。',
    retrying: '正在重试…',
    retry: '重试',
    table: '研究任务',
    question: '研究问题',
    stage: '阶段',
    nextStep: '下一步',
    updated: '更新时间',
    actions: '操作',
    adoptedTheoryCount: (count: number) => `${count} 个理论`,
    unknownTime: '时间未知',
    openActions: (title: string) => `打开研究操作：${title}`,
    continueResearch: '继续研究',
    deleteResearch: '删除研究',
    deleteTitle: '永久删除这项研究？',
    deleteDescription: '删除后，任务及其派生内容无法恢复。',
    deleteFailure: '删除失败，研究内容仍然保留。',
    cancel: '取消',
    deleting: '正在删除…',
    confirmDeletion: '确认永久删除',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    empty: {
      title: 'No research tasks yet',
      body: 'Start with a concrete social phenomenon. Stages, evidence, and next steps will be saved here.',
      start: 'Start your first study',
    },
    nextActionPrefix: 'Next: ',
    recent: {
      loading: 'Loading recent research',
      label: 'Recent research',
      unavailable: 'Recent research is unavailable',
      safeToReload: 'Your research is safe. You can request the list again.',
      reloading: 'Reloading…',
      reload: 'Reload research',
      recentlyUpdated: 'Recently updated',
      updatedAt: (time: string) => `Updated ${time}`,
    },
    all: {
      loading: 'Loading research tasks',
      unavailable: 'Research tasks are unavailable',
      safeToRetry: 'Your research is safe. Reconnect to continue.',
      retrying: 'Retrying…',
      retry: 'Try again',
      table: 'Research tasks',
      question: 'Research question',
      stage: 'Stage',
      nextStep: 'Next step',
      updated: 'Updated',
      actions: 'Actions',
      adoptedTheoryCount: (count: number) => `${count} theories`,
      unknownTime: 'Unknown time',
      openActions: (title: string) => `Open research actions: ${title}`,
      continueResearch: 'Continue research',
      deleteResearch: 'Delete research',
      deleteTitle: 'Permanently delete this research?',
      deleteDescription: 'The task and its derived content cannot be recovered after deletion.',
      deleteFailure: 'Deletion failed. Your research is still available.',
      cancel: 'Cancel',
      deleting: 'Deleting…',
      confirmDeletion: 'Permanently delete',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchWorkspaceCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
