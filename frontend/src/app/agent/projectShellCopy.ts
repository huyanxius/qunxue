import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  cancel: '取消',
  list: {
    newInProject: (projectTitle: string) => `在${projectTitle}中新建对话`,
    newConversation: '新建对话',
    materials: '项目材料',
    researchContext: '研究上下文',
    noConversations: '还没有对话',
    independentConversations: '独立对话',
    startNewConversation: '开始新对话',
    unassignedConversations: '未归属项目的对话会显示在这里',
    projectUnavailable: '项目暂不可用',
  },
  actions: {
    open: (projectTitle: string) => `${projectTitle}的项目操作`,
    menu: '项目操作',
    deleteProject: '删除项目',
    deleteTitle: (projectTitle: string) => `删除“${projectTitle}”？`,
    deleteDescription: '项目材料和研究内容将被删除，所属对话会保留为独立对话。',
    confirmDelete: '确认删除项目',
    deleting: '删除中…',
    delete: '删除',
    deletionFailed: '项目删除失败',
  },
  create: {
    title: '新建项目',
    name: '项目名称',
    creating: '创建中…',
    submit: '创建',
  },
  scope: {
    current: '当前项目',
    independent: '独立对话',
    conversationProject: '对话所属项目',
    switchProject: '切换项目',
    search: '搜索项目',
    chooseProject: '选择项目',
    noMatches: '没有匹配的项目',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    cancel: 'Cancel',
    list: {
      newInProject: (projectTitle: string) => `New conversation in ${projectTitle}`,
      newConversation: 'New conversation',
      materials: 'Materials',
      researchContext: 'Research context',
      noConversations: 'No conversations yet',
      independentConversations: 'Independent conversations',
      startNewConversation: 'Start a new conversation',
      unassignedConversations: 'Conversations without a project appear here',
      projectUnavailable: 'Project unavailable',
    },
    actions: {
      open: (projectTitle: string) => `Project actions for ${projectTitle}`,
      menu: 'Project actions',
      deleteProject: 'Delete project',
      deleteTitle: (projectTitle: string) => `Delete “${projectTitle}”?`,
      deleteDescription: 'Project materials and research will be deleted. Conversations will remain as independent conversations.',
      confirmDelete: 'Confirm delete project',
      deleting: 'Deleting…',
      delete: 'Delete',
      deletionFailed: 'Project could not be deleted',
    },
    create: {
      title: 'New project',
      name: 'Project name',
      creating: 'Creating…',
      submit: 'Create',
    },
    scope: {
      current: 'Current project',
      independent: 'Independent conversation',
      conversationProject: 'Conversation project',
      switchProject: 'Switch project',
      search: 'Search projects',
      chooseProject: 'Choose project',
      noMatches: 'No matching projects',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function agentProjectShellCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
