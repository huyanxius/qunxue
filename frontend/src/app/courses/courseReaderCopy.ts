import type { AppLocale } from '../../i18n/appLocale'

type CourseReaderCopy = {
  back: string
  tools: string
  hideChapters: string
  showChapters: string
  find: string
  findShortcut: string
  hidePanel: string
  showPanel: string
  reference: string
  passages: (count: number) => string
  zoom: string
  zoomLabel: string
  navigation: string
  chapters: string
  studyPanel: string
  studyTools: string
  evidence: string
  knowledge: string
  close: string
  copied: string
  copy: string
  copyError: string
  sourceFile: string
  selectText: string
  selectHelp: string
  original: (index: number) => string
  preparing: string
  failed: string
  notPrepared: string
}

const zh: CourseReaderCopy = {
  back: '返回课程', tools: '阅读工具', hideChapters: '收起章节', showChapters: '展开章节',
  find: '在材料中查找', findShortcut: '查找（⌘⇧F）', hidePanel: '收起学习侧栏', showPanel: '展开学习侧栏',
  reference: '课程参考资料', passages: (count) => `${count} 段原文`,
  zoom: '缩放', zoomLabel: '阅读缩放', navigation: '材料导航', chapters: '章节', studyPanel: '课程学习侧栏',
  studyTools: '课程学习工具', evidence: '原文依据', knowledge: '知识点', close: '关闭学习侧栏',
  copied: '已复制', copy: '复制原文与定位', copyError: '复制失败，请手动选择原文复制。',
  sourceFile: '来源文件', selectText: '选择一段原文', selectHelp: '点击正文或行号，查看原文内容与来源定位。',
  original: (index) => `原文 ${index}`,
  preparing: '正在整理课程知识点，完成后会显示在这里。',
  failed: '知识整理暂未完成，请到课程详情重试。', notPrepared: '知识点尚未整理完成。',
}

const en: CourseReaderCopy = {
  back: 'Back to course', tools: 'Reading tools', hideChapters: 'Hide chapters', showChapters: 'Show chapters',
  find: 'Find in document', findShortcut: 'Find (⌘⇧F)', hidePanel: 'Hide study panel', showPanel: 'Show study panel',
  reference: 'Course reference', passages: (count) => `${count} source ${count === 1 ? 'passage' : 'passages'}`,
  zoom: 'Zoom', zoomLabel: 'Reading zoom', navigation: 'Material navigation', chapters: 'Chapters', studyPanel: 'Course study panel',
  studyTools: 'Course study tools', evidence: 'Source evidence', knowledge: 'Key topics', close: 'Close study panel',
  copied: 'Copied', copy: 'Copy passage and location', copyError: 'Couldn’t copy. Select and copy the passage manually.',
  sourceFile: 'Source file', selectText: 'Select a passage', selectHelp: 'Choose a passage or line number to see the original text and its location.',
  original: (index) => `Passage ${index}`,
  preparing: 'Course topics are being prepared. They’ll appear here when ready.',
  failed: 'Couldn’t prepare course topics. Retry from the course details.', notPrepared: 'Course topics aren’t ready yet.',
}

export function getCourseReaderCopy(locale: AppLocale): CourseReaderCopy {
  return locale === 'en-US' ? en : zh
}
