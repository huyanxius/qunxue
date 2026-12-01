import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  hero: {
    title: '工作台',
    subtitle: '继续一项正在形成的研究，或从一个具体现象开始。',
    newResearch: '新建研究',
  },
  research: {
    inProgress: '正在进行',
    allHeading: '全部研究',
    recentHeading: '继续研究',
    viewLabel: '研究视图',
    recentTab: '最近',
    allTab: '查看全部',
    recentRegion: '最近研究',
  },
  destinations: {
    label: '知识与研究',
    title: '进入工作空间',
    navigationLabel: '工作空间入口',
    knowledge: {
      title: '知识库',
      description: '查找知识条目，回到来源与版本',
    },
    agent: {
      title: '研究 Agent',
      description: '提出问题，让研究从材料开始推进',
    },
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    hero: {
      title: 'Workbench',
      subtitle: 'Continue a developing study, or begin with a concrete social phenomenon.',
      newResearch: 'New research',
    },
    research: {
      inProgress: 'In progress',
      allHeading: 'All research',
      recentHeading: 'Continue research',
      viewLabel: 'Research view',
      recentTab: 'Recent',
      allTab: 'View all',
      recentRegion: 'Recent research',
    },
    destinations: {
      label: 'Knowledge & research',
      title: 'Enter a workspace',
      navigationLabel: 'Workspace destinations',
      knowledge: {
        title: 'Knowledge base',
        description: 'Find knowledge entries and trace them to sources and versions',
      },
      agent: {
        title: 'Research Agent',
        description: 'Ask a question and move research forward from evidence',
      },
    },
  },
} satisfies Record<AppLocale, typeof zh>

export function getWorkbenchHomeCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
