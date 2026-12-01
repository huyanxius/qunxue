import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  knowledge: {
    discipline: '学科知识库',
    courses: '课程知识库',
    frontier: '学术前沿',
  },
  destinations: {
    workbench: {
      label: '工作台',
      compact: '工作台',
    },
    agent: '研究 Agent',
    newResearch: {
      label: '新建研究',
      compact: '新建',
    },
    tools: {
      label: '研究工具',
      compact: '工具',
    },
    myResearch: {
      label: '我的研究',
      compact: '研究',
    },
    courses: '课程',
    knowledgeBase: {
      label: '知识库',
      compact: '知识',
    },
    knowledgeGraph: {
      label: '知识图谱',
      compact: '图谱',
    },
  },
  controls: {
    more: '更多',
    researchCanvas: '研究画布',
    conversationView: '对话视图',
    skipToContent: '跳到主要内容',
    openMenu: '打开导航菜单',
    brand: '群学致知工作台',
    closeMenu: '关闭导航菜单',
    drawer: '群学致知功能栏',
    expandSidebar: '展开侧栏',
    collapseSidebar: '收起侧栏',
    mobileNavigation: '移动主导航',
    mainNavigation: '桌面主导航',
    conversationViews: '对话视图',
  },
  account: {
    researcher: '研究者',
    initial: '研',
    nameLabel: (accountName: string) => `账户 ${accountName}`,
    signOutFailed: '退出失败，请重试',
    signOut: '退出登录',
    checking: '正在确认账户',
    signIn: '登录',
  },
  notifications: {
    title: '通知',
    panel: '通知栏',
    close: '关闭通知',
    categories: '通知分类',
    filters: {
      all: '全部',
      updates: '更新日志',
      messages: '消息',
    },
    deepResearch: {
      title: '深度研究现已上线',
      body: '我们已上线“深度研究”功能。它会自动让 Agent 规划任务，完成知识库检索、研究分析网页内容，并补充输出研究结果。欢迎体验这一整条研究链路。',
      date: '9月4日',
    },
    serviceDelay: {
      title: '外部服务响应延迟',
      body: '部分外部服务当前响应延迟，相关请求可能需要更长时间完成。我们正在持续关注服务状态，感谢理解。',
      date: '9月3日',
    },
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    knowledge: {
      discipline: 'Discipline library',
      courses: 'Course library',
      frontier: 'Academic frontier',
    },
    destinations: {
      workbench: {
        label: 'Workbench',
        compact: 'Home',
      },
      agent: 'Research Agent',
      newResearch: {
        label: 'New research',
        compact: 'New',
      },
      tools: {
        label: 'Research tools',
        compact: 'Tools',
      },
      myResearch: {
        label: 'My research',
        compact: 'Research',
      },
      courses: 'Courses',
      knowledgeBase: {
        label: 'Knowledge base',
        compact: 'Library',
      },
      knowledgeGraph: {
        label: 'Knowledge graph',
        compact: 'Graph',
      },
    },
    controls: {
      more: 'More',
      researchCanvas: 'Research canvas',
      conversationView: 'Conversation view',
      skipToContent: 'Skip to main content',
      openMenu: 'Open navigation menu',
      brand: 'Qunxue Zhizhi workbench',
      closeMenu: 'Close navigation menu',
      drawer: 'Qunxue Zhizhi navigation',
      expandSidebar: 'Expand sidebar',
      collapseSidebar: 'Collapse sidebar',
      mobileNavigation: 'Mobile navigation',
      mainNavigation: 'Main navigation',
      conversationViews: 'Conversation views',
    },
    account: {
      researcher: 'Researcher',
      initial: 'R',
      nameLabel: (accountName: string) => `Account ${accountName}`,
      signOutFailed: 'Sign out failed. Try again',
      signOut: 'Sign out',
      checking: 'Checking account',
      signIn: 'Sign in',
    },
    notifications: {
      title: 'Notifications',
      panel: 'Notifications panel',
      close: 'Close notifications',
      categories: 'Notification categories',
      filters: {
        all: 'All',
        updates: 'Updates',
        messages: 'Messages',
      },
      deepResearch: {
        title: 'Deep Research is now available',
        body: 'Deep Research is now available. It automatically asks the Agent to plan tasks, search the knowledge base, analyze research pages, and complete the final research output. Try the full research workflow.',
        date: 'Sep 4',
      },
      serviceDelay: {
        title: 'External service response delays',
        body: 'Some external services are currently experiencing response delays, so related requests may take longer to complete. We are monitoring the service status closely.',
        date: 'Sep 3',
      },
    },
  },
} satisfies Record<AppLocale, typeof zh>

/** Copy owned by the shared app frame; route and UI behavior remain in PageShell. */
export function getAppNavigationCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
