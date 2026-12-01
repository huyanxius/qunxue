import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  shell: {
    embeddedLabel: '研究 Agent 对话栏',
    standaloneLabel: '社会学 Agent 对话',
    openHistory: '打开研究记录',
    history: '研究记录',
    actions: '对话操作',
    materials: '研究材料',
    content: '对话内容',
    loading: '正在恢复对话…',
    closeError: '关闭错误提示',
  },
  attachments: {
    region: '本轮附件',
    added: '已添加',
    remove: (filename: string) => `移除附件 ${filename}`,
    uploading: '正在上传…',
    add: '添加研究材料',
    upload: '上传文件',
    fromLibrary: '从研究材料添加',
    openLibrary: '查看材料库',
  },
  input: {
    label: '问社会学 Agent',
    placeholder: '问一个问题，或描述你正在理解的现象',
  },
  web: {
    search: '联网搜索',
    on: '联网已开启',
  },
  mode: {
    choose: '选择 Agent 模式',
    standard: '标准',
    standardTitle: '标准模式',
    standardDescription: '知识库优先，按需补充联网资料',
    deepResearch: '深入研究',
    deepResearchDescription: '最大思考强度，多轮检索知识库与网页，并形成详细研究计划',
    intro: {
      label: '深入研究介绍',
      close: '关闭深入研究介绍',
      newFeature: '新功能',
      description: '让 Agent 多轮检索知识库与网页，整理出一份带证据的研究结果。',
      later: '稍后再说',
      tryIt: '试试看',
    },
  },
  send: {
    stop: '停止生成',
    loading: 'Agent 正在加载',
    submit: '发送给社会学 Agent',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    shell: {
      embeddedLabel: 'Research Agent conversation panel',
      standaloneLabel: 'Sociology Agent conversation',
      openHistory: 'Open research history',
      history: 'History',
      actions: 'Conversation actions',
      materials: 'Research materials',
      content: 'Conversation content',
      loading: 'Loading conversation…',
      closeError: 'Close error message',
    },
    attachments: {
      region: 'Attachments for this turn',
      added: 'Added',
      remove: (filename: string) => `Remove attachment ${filename}`,
      uploading: 'Uploading…',
      add: 'Add research material',
      upload: 'Upload a file',
      fromLibrary: 'Add from research materials',
      openLibrary: 'Open material library',
    },
    input: {
      label: 'Ask the Sociology Agent',
      placeholder: 'Ask a question or describe a phenomenon you are trying to understand',
    },
    web: {
      search: 'Web search',
      on: 'Web on',
    },
    mode: {
      choose: 'Choose Agent mode',
      standard: 'Standard',
      standardTitle: 'Standard mode',
      standardDescription: 'Knowledge first, with web sources as needed',
      deepResearch: 'Deep research',
      deepResearchDescription: 'Maximum reasoning with multi-round knowledge and web research',
      intro: {
        label: 'Deep research introduction',
        close: 'Close deep research introduction',
        newFeature: 'New feature',
        description: 'Ask the Agent to search your knowledge base and the web, then shape the evidence into a research result.',
        later: 'Maybe later',
        tryIt: 'Try it',
      },
    },
    send: {
      stop: 'Stop generating',
      loading: 'Agent is loading',
      submit: 'Send to the Sociology Agent',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function agentComposerCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
