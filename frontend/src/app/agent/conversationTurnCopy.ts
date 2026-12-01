import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  handoff: {
    start: {
      region: '研究建议',
      preparing: '正在整理研究起点…',
      open: '去新建研究',
    },
    knowledge: {
      region: '知识库建议',
      caption: '去知识库阅读',
      detail: '查看完整条目、来源与当前发布版本',
      open: '打开知识条目',
    },
    graph: {
      region: '知识图谱建议',
      caption: '沿知识关系探索',
      detail: '从这个节点继续查看关联概念与理论',
      open: '查看知识节点',
    },
  },
  progress: {
    readingMaterials: '正在阅读研究材料',
    searchingPersonal: '正在检索个人材料',
    searchingKnowledge: '正在检索知识库',
    comparingTheory: '正在比较理论视角',
    preparingFramework: '正在整理研究框架',
    updating: '正在更新研究进度',
    writing: '正在生成回答',
    understanding: '正在理解并整理研究问题',
  },
  trace: {
    running: 'Agent 正在调用工具',
    interrupted: '工具调用已中断',
    failed: '工具调用未完成',
    completed: 'Agent 已完成工具调用',
    region: 'Agent 工作过程',
    stepCount: (count: number) => `${count} 个实际步骤 · 按需使用知识库`,
    openActivity: '查看活动',
    steps: {
      interrupted: '已中断',
      running: '进行中',
      failed: '失败',
      completed: '已完成',
    },
  },
  evidence: {
    region: '回答证据',
    label: '依据',
    view: (label: string) => `查看证据：${label}`,
    courseMaterial: '课程资料',
    origins: {
      knowledge: '群学知识库',
      courseMaterials: '课程资料',
      personal: '你的研究材料',
      web: '公开网页',
      region: '本轮证据来源',
      label: '本轮引用',
    },
  },
  actions: {
    copied: '已复制',
    copyFailed: '复制失败',
    copyAnswer: '复制回答',
    copy: '复制',
    regenerate: '重新生成',
    continueResearch: '继续研究',
    retryTurn: '重试本轮',
    retryQuestion: '从本轮问题重试',
  },
  answer: {
    agentLabel: '群学 Agent',
    preparing: 'Agent 正在组织问题与证据…',
    stoppedRetained: (count: number) => `本轮已停止，已保留生成内容和 ${count} 个已完成步骤。`,
    stoppedBeforeSave: '本轮已停止，未保存未完成的回答。',
    noCredits: '额度不足。',
    viewCredits: '查看积分',
    provenance: {
      noKnowledgeSource: '已检索知识库，但没有可展示的来源，请谨慎引用。',
      noPersonalSource: '已检索个人材料，但没有可展示的原文位置，请谨慎引用。',
      notSearched: '未调用知识库 · 以下内容仅作工作假设，请结合材料核验。',
    },
    aiNotice: 'AI 生成内容，请核对来源后使用',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    handoff: {
      start: {
        region: 'Research suggestion',
        preparing: 'Preparing research…',
        open: 'Open new research',
      },
      knowledge: {
        region: 'Knowledge base suggestion',
        caption: 'Read in the knowledge base',
        detail: 'View the full entry, its sources, and the current release',
        open: 'Open knowledge entry',
      },
      graph: {
        region: 'Knowledge graph suggestion',
        caption: 'Explore related knowledge',
        detail: 'Continue from this node to related concepts and theories',
        open: 'View knowledge node',
      },
    },
    progress: {
      readingMaterials: 'Reading research materials',
      searchingPersonal: 'Searching personal research materials',
      searchingKnowledge: 'Searching the knowledge base',
      comparingTheory: 'Comparing theoretical perspectives',
      preparingFramework: 'Preparing the research framework',
      updating: 'Updating research progress',
      writing: 'Writing the answer',
      understanding: 'Understanding and structuring the research question',
    },
    trace: {
      running: 'Agent is using tools',
      interrupted: 'Tool activity was interrupted',
      failed: 'Tool activity did not complete',
      completed: 'Agent completed its tool activity',
      region: 'Agent activity',
      stepCount: (count: number) => `${count} actual steps · knowledge used as needed`,
      openActivity: 'View activity',
      steps: {
        interrupted: 'Interrupted',
        running: 'In progress',
        failed: 'Failed',
        completed: 'Completed',
      },
    },
    evidence: {
      region: 'Answer evidence',
      label: 'Evidence',
      view: (label: string) => `View evidence: ${label}`,
      courseMaterial: 'Course material',
      origins: {
        knowledge: 'Qunxue knowledge',
        courseMaterials: 'Course materials',
        personal: 'Your materials',
        web: 'Public web',
        region: 'Evidence sources for this answer',
        label: 'Cited this turn',
      },
    },
    actions: {
      copied: 'Copied',
      copyFailed: 'Copy failed',
      copyAnswer: 'Copy answer',
      copy: 'Copy',
      regenerate: 'Regenerate',
      continueResearch: 'Continue research',
      retryTurn: 'Retry this turn',
      retryQuestion: 'Retry this question',
    },
    answer: {
      agentLabel: 'Qunxue Agent',
      preparing: 'Agent is organizing the question and evidence…',
      stoppedRetained: (count: number) => `This turn was stopped. Its generated content and ${count} completed steps were retained.`,
      stoppedBeforeSave: 'This turn was stopped before an unfinished answer was saved.',
      noCredits: 'Not enough credits.',
      viewCredits: 'View credits',
      provenance: {
        noKnowledgeSource: 'The knowledge base was searched, but no displayable source was returned. Cite with care.',
        noPersonalSource: 'Personal materials were searched, but no displayable source position was returned. Cite with care.',
        notSearched: 'Knowledge base not searched · treat this as a working hypothesis and verify it against your materials.',
      },
      aiNotice: 'AI-generated content. Verify the sources before use.',
    },
  },
} satisfies Record<AppLocale, typeof zh>

/** Copy for one rendered Agent turn, not protocol, tool metadata, or provider text. */
export function getConversationTurnCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
