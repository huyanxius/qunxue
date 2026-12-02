import type { AppLocale } from '../../i18n/appLocale'

// Existing stage values are sent to the research-task API. Display labels must not replace them.
export const existingResearchStages = ['材料整理', '研究设计', '田野进行中', '分析与编码', '写作与修订'] as const

const zh = {
  back: '返回从零开始',
  badge: '已有研究',
  heading: '把正在进行的研究接进来',
  intro: '建立一个项目，再把已有的访谈、田野记录或文献作为首批材料导入。它们会继续留在同一项研究里。',
  title: '项目名称',
  titlePlaceholder: '例如：社区照护田野研究',
  stage: '当前阶段',
  stages: {
    材料整理: '材料整理',
    研究设计: '研究设计',
    田野进行中: '田野进行中',
    分析与编码: '分析与编码',
    写作与修订: '写作与修订',
  } satisfies Record<(typeof existingResearchStages)[number], string>,
  method: '方法取向',
  optional: '可选',
  methodPlaceholder: '例如：质性访谈',
  choose: '选择初始材料',
  hint: '可一次选择多份 PDF、DOCX、TXT 或 Markdown',
  submit: '建立项目并导入材料',
  busy: '正在建立并导入…',
  manifestName: '待导入材料',
  manifestTitle: '初始材料',
  empty: '尚未选择',
  instructions: '选择文件后，这里会列出即将归入项目的材料。',
  footer: '建立后会直接进入这项研究的材料工作台。',
  unsupported: (name: string) => `${name} 不是可导入的 PDF、DOCX、TXT 或 Markdown 文件。`,
  remove: (name: string) => `移除 ${name}`,
  count: (count: number) => `${count} 份`,
  unknownError: '项目暂时无法建立，请重试。',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    back: 'Start from scratch instead',
    badge: 'Existing research',
    heading: 'Bring in an existing research project',
    intro: 'Create a project and import your existing interviews, field notes or literature as its first materials. They will stay together in the same project.',
    title: 'Project name',
    titlePlaceholder: 'e.g. Field study on community care',
    stage: 'Current stage',
    stages: {
      材料整理: 'Collecting materials',
      研究设计: 'Research design',
      田野进行中: 'Fieldwork in progress',
      分析与编码: 'Analysis and coding',
      写作与修订: 'Writing and revision',
    },
    method: 'Methodological approach',
    optional: 'Optional',
    methodPlaceholder: 'e.g. Qualitative interviews',
    choose: 'Choose initial materials',
    hint: 'Select multiple PDF, DOCX, TXT or Markdown files at once.',
    submit: 'Create project and import materials',
    busy: 'Creating and importing…',
    manifestName: 'Materials to import',
    manifestTitle: 'Initial materials',
    empty: 'No files selected',
    instructions: 'Selected files will be listed here before they are added to the project.',
    footer: 'After creation, you’ll go straight to this project’s materials workspace.',
    unsupported: (name: string) => `${name} is not a supported PDF, DOCX, TXT or Markdown file.`,
    remove: (name: string) => `Remove ${name}`,
    count: (count: number) => count === 1 ? '1 file' : `${count} files`,
    unknownError: 'Could not create the project. Try again.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getExistingResearchEntryCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
