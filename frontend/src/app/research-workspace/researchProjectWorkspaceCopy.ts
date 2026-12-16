import type { AppLocale } from '../../i18n/appLocale'
import type { ResearchWorkspaceTool } from './researchProjectWorkspaceModel'

const zhTools = {
  map: '地图',
  materials: '材料',
  analysis: '分析',
  theory: '理论',
  method: '方法',
  writing: '文稿',
  archive: '归档',
} satisfies Record<ResearchWorkspaceTool, string>

const enTools = {
  map: 'Map',
  materials: 'Materials',
  analysis: 'Analysis',
  theory: 'Theory',
  method: 'Methods',
  writing: 'Writing',
  archive: 'Archive',
} satisfies Record<ResearchWorkspaceTool, string>

const zh = {
  tools: zhTools,
  workspace: '研究项目工作区',
  toolNavigation: '研究中心工具',
  allResearch: '全部研究',
  mobileViews: '移动工作区视图',
  workspaceContent: '内容',
  contentRegion: '中心工具区',
  documentEntry: {
    loading: '正在打开研究文稿…',
    unavailable: '研究文稿暂时打不开',
    recovery: '已保存的文稿仍然保留。可以重新加载当前页面，或先使用其他研究工具。',
    reload: '重新加载页面',
    renderFailed: '文稿区暂时无法显示',
    renderRecovery: '可在原处重试，也可以切换其他研究工具。重试不会刷新页面。',
    retryRender: '重试文稿区',
  },
  resizeAgent: '调整 Agent 对话栏宽度',
  discussTool: (tool: ResearchWorkspaceTool) => `和 Agent 讨论当前${zhTools[tool]}`,
  codingWorkspace: '研究编码工作区',
  materialLibrary: '返回材料库',
  codingToolNavigation: '研究工具',
  discussCoding: '和 Agent 讨论当前研究材料与编码',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    tools: enTools,
    workspace: 'Research project workspace',
    toolNavigation: 'Project tools',
    allResearch: 'All research',
    mobileViews: 'Mobile workspace views',
    workspaceContent: 'Workspace',
    contentRegion: 'Workspace content',
    documentEntry: {
      loading: 'Opening the research document…',
      unavailable: 'Couldn’t open the research document',
      recovery: 'Your saved document is still there. Reload this page or use another research tool.',
      reload: 'Reload page',
      renderFailed: 'The document workspace could not be displayed',
      renderRecovery: 'Retry here or open another project tool. Retrying keeps the rest of the workspace open.',
      retryRender: 'Retry the document workspace',
    },
    resizeAgent: 'Resize Agent conversation panel',
    discussTool: (tool: ResearchWorkspaceTool) => `Discuss the ${tool === 'writing' ? 'current draft' : enTools[tool].toLowerCase()} with the Agent`,
    codingWorkspace: 'Research coding workspace',
    materialLibrary: 'Back to material library',
    codingToolNavigation: 'Research tools',
    discussCoding: 'Discuss research materials and coding with the Agent',
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchProjectWorkspaceCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
