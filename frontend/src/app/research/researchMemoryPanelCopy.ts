import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  actions: { cancel: '取消', refreshRecords: '刷新记录' },
  scope: {
    personal: {
      heading: 'Agent 记住了什么', name: '个人记忆', detailName: '个人记忆',
      editorPrompt: '希望 Agent 记住什么？', saveTo: '保存到个人记忆', table: '个人记忆列表',
      useMemory: '使用个人记忆',
      useDescription: '在对话中按需参考你的个人记忆。关闭后保留内容，不会同时关闭学习。',
      paused: '已暂停在对话中使用个人记忆，保存的内容仍可查看。',
      introduction: '这里会逐渐形成 Agent 对你的了解。你可以先添加一条记忆，也可以在对话中让它记住。',
    },
    project: {
      heading: '关于这个项目', name: '项目记忆', detailName: '当前项目',
      editorPrompt: '希望在这个项目里记住什么？', saveTo: '保存到项目记忆', table: '项目记忆列表',
      useMemory: '使用项目记忆',
      useDescription: '在当前项目的对话中按需参考这些记忆。关闭后保留内容，不会同时关闭学习。',
      paused: '已暂停在对话中使用项目记忆，保存的内容仍可查看。',
      introduction: '这里保存当前项目的研究约定。你可以先添加一条，也可以在项目对话中让 Agent 记住。',
    },
  },
  overview: {
    region: '记忆概览', loadingCount: '正在读取…', count: (count: number) => count + ' 条记忆',
    limit: (max: number) => '上限 ' + max + ' 条',
    loading: '正在读取记忆…', waiting: 'Agent 正在整理记忆概览…',
    retry: '重新整理', cannotRead: '暂时无法读取记忆。',
    basis: '根据已保存的记忆整理，仅供阅读；Agent 每轮按需参考。',
    atCapacity: (max: number) => '已达到 ' + max + ' 条上限，可编辑已有记忆，或删除后再添加。',
    alsoPersonal: '项目对话也会参考已开启的个人记忆。',
  },
  settings: {
    title: '记忆设置', learn: '从对话中学习',
    learnDescription: '对话闲置后，后台整理值得保留的信息。此开关独立控制学习；关闭后仍可手动添加或在对话中明确要求记住。',
  },
  editor: {
    add: '添加记忆', edit: '编辑记忆', close: '关闭编辑',
    placeholder: '例如：比较不同解释时，先回到原始材料核验。',
    byteCount: (bytes: number, max: number | undefined, tooLong: boolean) =>
      '本条 ' + bytes + ' / ' + (max ?? '…') + ' 字节（UTF-8）' + (tooLong ? '，请缩短内容后保存。' : '；通常一个汉字占 3 字节。'),
    save: '保存记忆', saving: '保存中…',
  },
  records: {
    region: '记忆明细', show: '查看记忆明细', hide: '收起记忆明细',
    preserved: '手动添加、修改或明确要求记住的内容，后台学习不会覆盖；这不代表每轮对话都会加载全文。',
    search: '搜索记忆', searchPlaceholder: '搜索记忆内容', originFilter: '记忆来源', allOrigins: '全部来源',
    sort: '记忆排序', recent: '最近更新', oldest: '最早更新',
    content: '记忆内容', origin: '来源', updated: '更新于',
    originLabels: { manual: '手动记录', explicit: '对话中记住', learned: '自动整理' },
    open: (content: string) => '查看记忆：' + content,
    noMatch: '没有匹配的记忆', noMatchDetail: '换一个关键词，或查看全部来源。',
    empty: '还没有记忆', emptyDetail: '手动添加，或在对话中让 Agent 记住。',
  },
  detail: {
    title: '记忆详情', close: '关闭记忆详情', edit: '编辑', delete: '删除',
    scope: '范围', created: '创建于', source: '来源原话', sourceLink: '打开来源对话',
    history: '修改历史', latestVersions: (count: number) => '最近 ' + count + ' 个版本',
    loadingHistory: '正在读取修改历史…',
    revision: (version: number, date: string, origin: string) => '第 ' + version + ' 版 · ' + date + ' · ' + origin,
  },
  dialog: {
    title: '确认删除记忆',
    description: '删除这条记忆及其修改历史？原始对话仍保留。',
    previewDescription: '删除这条示例记忆？刷新预览可以恢复。',
    confirm: '确认删除',
    cannotOpen: '删除确认暂时无法打开，请刷新页面后再试。',
  },
  preview: {
    detail: '示例预览 · 修改不会写入真实记忆', leave: '查看真实记忆', restore: '恢复示例',
  },
  notices: {
    saved: '记忆已保存。', deleted: '记忆已删除。', settingsSaved: '记忆设置已保存。',
    previewSaved: '示例已更新，仅保留在当前预览。', previewDeleted: '示例已删除，刷新可恢复。',
    previewSettings: '示例设置已更新。', previewRestored: '示例已恢复。',
  },
  errors: {
    byteLimit: (max: number) => '每条记忆最多 ' + max + ' 字节（UTF-8），请缩短内容。',
    entryLimit: (max: number) => '此范围最多保存 ' + max + ' 条记忆，请先删除不再需要的条目。',
    fallback: '操作未完成，请重试。',
    conflict: '这条记录已在别处更新，请刷新后再试。',
    session: '登录状态已失效，请重新登录。',
    unavailable: '此记忆暂不可访问。',
    throttled: '请求过于频繁，请稍后再试。',
    overviewConflict: '记忆已更新，请刷新记录后重新整理。',
    overviewBusy: '正在整理记忆，请稍后重试。',
    overviewUnavailable: '概览暂未生成，你仍可查看和编辑记忆明细。',
    validation: '这条记忆无法保存，请检查内容后重试。',
    operation: {
      read: '记忆暂时无法保存或读取，请稍后重试。',
      save: '记忆暂时无法保存或读取，请稍后重试。',
      remove: '记忆暂时无法保存或读取，请稍后重试。',
      settings: '记忆暂时无法保存或读取，请稍后重试。',
      history: '记忆暂时无法保存或读取，请稍后重试。',
      afterWrite: '记忆暂时无法保存或读取，请稍后重试。',
    },
  },
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    actions: { cancel: 'Cancel', refreshRecords: 'Refresh records' },
    scope: {
      personal: {
        heading: 'What the agent remembers', name: 'Personal memory', detailName: 'Personal memory',
        editorPrompt: 'What should the agent remember?', saveTo: 'Save to personal memory', table: 'Personal memory records',
        useMemory: 'Use personal memory',
        useDescription: 'Use your personal memories in conversations when relevant. Turning this off keeps your memories and does not stop learning.',
        paused: 'Personal memories are not used in conversations. You can still view them here.',
        introduction: 'Add a memory here, or ask the agent to remember something in a conversation.',
      },
      project: {
        heading: 'About this project', name: 'Project memory', detailName: 'This project',
        editorPrompt: 'What should the agent remember for this project?', saveTo: 'Save to project memory', table: 'Project memory records',
        useMemory: 'Use project memory',
        useDescription: 'Use these memories in conversations for this project. Turning this off keeps the memories and does not stop learning.',
        paused: 'Project memories are not used in conversations. You can still view them here.',
        introduction: 'Keep research decisions for this project here. Add a memory or ask the agent to remember it in a project conversation.',
      },
    },
    overview: {
      region: 'Memory overview', loadingCount: 'Loading…', count: (count: number) => count + (count === 1 ? ' memory' : ' memories'),
      limit: (max: number) => 'Limit: ' + max,
      loading: 'Loading memories…', waiting: 'The agent is preparing a memory overview…',
      retry: 'Try again', cannotRead: 'Memories could not be loaded.',
      basis: 'Based on saved memories for reference. The agent uses them when relevant.',
      atCapacity: (max: number) => 'You have reached the limit of ' + max + ' memories. Edit an existing memory or delete one before adding another.',
      alsoPersonal: 'Project conversations can also use personal memory if it is enabled.',
    },
    settings: {
      title: 'Memory settings', learn: 'Learn from conversations',
      learnDescription: 'After a conversation goes idle, the agent can save useful details. If you turn this off, you can still add memories yourself or ask the agent to remember something.',
    },
    editor: {
      add: 'Add memory', edit: 'Edit memory', close: 'Close editor',
      placeholder: 'For example: Check the original source before comparing explanations.',
      byteCount: (bytes: number, max: number | undefined, tooLong: boolean) =>
        bytes + ' / ' + (max ?? '…') + ' bytes (UTF-8)' + (tooLong ? '. Shorten the text before saving.' : '.'),
      save: 'Save memory', saving: 'Saving…',
    },
    records: {
      region: 'Memory records', show: 'Show memory records', hide: 'Hide memory records',
      preserved: 'Automatic learning does not overwrite memories you added, edited, or explicitly asked the agent to remember. Not every conversation loads the full text.',
      search: 'Search memories', searchPlaceholder: 'Search', originFilter: 'Memory source', allOrigins: 'All sources',
      sort: 'Sort memories', recent: 'Recently updated', oldest: 'Oldest first',
      content: 'Memory', origin: 'Source', updated: 'Updated',
      originLabels: { manual: 'Added manually', explicit: 'Remembered in conversation', learned: 'Learned automatically' },
      open: (content: string) => 'View memory: ' + content,
      noMatch: 'No matching memories', noMatchDetail: 'Try another search or choose All sources.',
      empty: 'No memories yet', emptyDetail: 'Add one yourself or ask the agent to remember something in a conversation.',
    },
    detail: {
      title: 'Memory details', close: 'Close memory details', edit: 'Edit', delete: 'Delete',
      scope: 'Scope', created: 'Created', source: 'Original quote', sourceLink: 'Open source conversation',
      history: 'Revision history', latestVersions: (count: number) => 'Latest ' + count + (count === 1 ? ' version' : ' versions'),
      loadingHistory: 'Loading revision history…',
      revision: (version: number, date: string, origin: string) => 'Version ' + version + ' · ' + date + ' · ' + origin,
    },
    dialog: {
      title: 'Delete memory?',
      description: 'This deletes the memory and its revision history. The original conversation is kept.',
      previewDescription: 'Delete this sample memory? Refresh the preview to restore it.',
      confirm: 'Delete memory',
      cannotOpen: 'The confirmation dialog could not open. Reload the page before trying again.',
    },
    preview: {
      detail: 'Sample preview. Changes do not affect saved memories.', leave: 'View saved memories', restore: 'Restore sample memories',
    },
    notices: {
      saved: 'Memory saved.', deleted: 'Memory deleted.', settingsSaved: 'Memory settings saved.',
      previewSaved: 'Sample memory updated in this preview.', previewDeleted: 'Sample memory deleted. Refresh the preview to restore it.',
      previewSettings: 'Sample settings updated.', previewRestored: 'Sample memories restored.',
    },
    errors: {
      byteLimit: (max: number) => 'Each memory can contain up to ' + max + ' UTF-8 bytes. Shorten the text before saving.',
      entryLimit: (max: number) => 'This scope can store up to ' + max + ' memories. Delete one before adding another.',
      fallback: 'The action did not complete. Try again.',
      conflict: 'This record changed elsewhere. Refresh records before trying again.',
      session: 'Your session expired. Sign in again to continue.',
      unavailable: 'This memory may be unavailable or you may not have access.',
      throttled: 'Too many requests. Wait a moment before trying again.',
      overviewConflict: 'The memories changed. Refresh records before rebuilding the overview.',
      overviewBusy: 'An overview is already being prepared. Try again shortly.',
      overviewUnavailable: 'The overview is unavailable. You can still view and edit memory records.',
      validation: 'The memory could not be saved. Check the text and current limits, then try again.',
      operation: {
        read: 'Could not load memories. Refresh records to try again.',
        save: 'Could not save the memory. Try again in a moment.',
        remove: 'Could not delete the memory. Try again in a moment.',
        settings: 'Could not save memory settings. Try again in a moment.',
        history: 'Could not load revision history. Try again in a moment.',
        afterWrite: 'Your change was saved, but the list could not refresh. Refresh records to see the latest version.',
      },
    },
  },
} satisfies Record<AppLocale, typeof zh>

export type MemoryPanelCopy = typeof zh
export type MemoryPanelNotice = keyof MemoryPanelCopy['notices']
export type MemoryPanelFailure =
  | { kind: 'request'; operation: keyof MemoryPanelCopy['errors']['operation'] | 'overview'; cause: unknown }
  | { kind: 'byteLimit' | 'entryLimit'; max: number }
  | { kind: 'dialog' }

export const getResearchMemoryPanelCopy = (locale: AppLocale) => byLocale[locale]

export function displayMemoryPanelFailure(locale: AppLocale, failure: MemoryPanelFailure): string {
  const { errors, dialog } = byLocale[locale]
  if (failure.kind === 'dialog') return dialog.cannotOpen
  if (failure.kind !== 'request') return errors[failure.kind](failure.max)

  const { cause, operation } = failure
  // Respect the established Chinese business message. Do not echo server messages or errors in English.
  if (locale === 'zh-CN') return cause instanceof Error ? cause.message : errors.fallback
  const status = cause instanceof Error && 'status' in cause && typeof cause.status === 'number' ? cause.status : undefined
  if (status === 401) return errors.session
  if (operation === 'overview') {
    if (status === 409) return errors.overviewConflict
    if (status === 429) return errors.overviewBusy
    return errors.overviewUnavailable
  }
  if (operation === 'afterWrite') return errors.operation.afterWrite
  if (status === 409) return errors.conflict
  if (status === 403 || status === 404) return errors.unavailable
  if (status === 429) return errors.throttled
  if (status === 422 && operation === 'save') return errors.validation
  return errors.operation[operation]
}
