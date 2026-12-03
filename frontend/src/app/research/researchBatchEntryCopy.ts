import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  chooseMaterial: '选择材料并批量编码',
  importing: '正在导入…',
  importResearchMaterials: '导入研究材料',
  addDialog: '添加材料',
  chooseFile: '选择文件',
  saveToStudy: '保存到研究',
  studyLabel: '材料所属研究',
  addToStudy: (title: string) => '添加到「' + title + '」',
  savedNotices: {
    needsTranscript: '文件已保存，本次批量编码未启动。请在研究材料中查看文件，先生成或导入文字稿。',
    checkProcessing: '文件已保存，本次批量编码未启动。请在研究材料中查看处理状态。',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    chooseMaterial: 'Batch-code a file',
    importing: 'Importing…',
    importResearchMaterials: 'Import research materials',
    addDialog: 'Add material',
    chooseFile: 'Choose file',
    saveToStudy: 'Save to project',
    studyLabel: 'Research project for this material',
    addToStudy: (title: string) => 'Add to “' + title + '”',
    savedNotices: {
      needsTranscript: 'Original file saved. Batch coding did not start. Generate or import a transcript in Research Materials, then retry batch coding.',
      checkProcessing: 'Original file saved. Batch coding did not start. Check its processing status in Research Materials.',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export type ResearchBatchSavedNotice = keyof typeof zh.savedNotices

export function getResearchBatchEntryCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
