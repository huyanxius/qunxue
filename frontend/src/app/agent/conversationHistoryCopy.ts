import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  rail: {
    projectCreationFailed: '项目创建失败',
    conversationRenameFailed: '对话名称修改失败',
    conversationDeleteFailed: '对话删除失败',
    label: 'Agent 对话记录',
    projects: '项目',
    loading: '正在加载记录…',
    openActions: '打开对话操作',
    rename: '修改名称',
    deleteConversation: '删除对话',
    renameTitle: '修改对话名称',
    saveName: '保存对话名称',
    save: '保存',
    deleteTitle: '删除这段对话？',
    confirmDelete: '确认删除对话',
    delete: '删除',
  },
  dialog: {
    label: '研究记录',
    title: '对话记录',
    subtitle: '继续一个已有问题',
    close: '关闭研究记录',
    search: '搜索研究记录',
    searchPlaceholder: '搜索问题',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    rail: {
      projectCreationFailed: 'Project could not be created',
      conversationRenameFailed: 'Conversation could not be renamed',
      conversationDeleteFailed: 'Conversation could not be deleted',
      label: 'Agent conversation history',
      projects: 'Projects',
      loading: 'Loading history…',
      openActions: 'Open conversation actions',
      rename: 'Rename',
      deleteConversation: 'Delete conversation',
      renameTitle: 'Rename conversation',
      saveName: 'Save conversation name',
      save: 'Save',
      deleteTitle: 'Delete this conversation?',
      confirmDelete: 'Confirm delete conversation',
      delete: 'Delete',
    },
    dialog: {
      label: 'Research history',
      title: 'Conversation history',
      subtitle: 'Continue an existing question',
      close: 'Close research history',
      search: 'Search research history',
      searchPlaceholder: 'Search questions',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function conversationHistoryCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
