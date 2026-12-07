export type DocumentWorkspaceCopy = {
  workspace: string
  find: string
  findPlaceholder: string
  clear: string
  matches: (count: number) => string
  segments: (count: number) => string
  navigation: string
  noChapters: string
  reader: string
  reading: string
  line: string
  original: string
  noMatch: string
  noSegments: string
  pagination: string
  previous: string
  next: string
  page: (page: number, count: number) => string
  locate: (location: string) => string
}

const zh: DocumentWorkspaceCopy = {
  workspace: '材料阅读台',
  find: '在材料中查找',
  findPlaceholder: '查找原文、页码或定位',
  clear: '清除材料查找',
  matches: (count) => `${count} 处命中`,
  segments: (count) => `${count} 段原文`,
  navigation: '章节导航',
  noChapters: '此文件没有可识别的章节，可使用原文查找。',
  reader: '文档阅读器',
  reading: '正在读取原文结构',
  line: '行',
  original: '原文',
  noMatch: '没有匹配的原文。换个词试试。',
  noSegments: '暂时没有可展示的片段。',
  pagination: '文档分页',
  previous: '上一页',
  next: '下一页',
  page: (page, count) => `第 ${page} / ${count} 页`,
  locate: (location) => `定位到${location}`,
}

const en: DocumentWorkspaceCopy = {
  workspace: 'Materials reader',
  find: 'Find in document',
  findPlaceholder: 'Search text, pages, or locations',
  clear: 'Clear document search',
  matches: (count) => `${count} ${count === 1 ? 'match' : 'matches'}`,
  segments: (count) => `${count} source ${count === 1 ? 'passage' : 'passages'}`,
  navigation: 'Chapter navigation',
  noChapters: 'No chapters were detected. Use document search to find a passage.',
  reader: 'Document reader',
  reading: 'Reading the document structure',
  line: 'Line',
  original: 'Source text',
  noMatch: 'No passages match. Try another search.',
  noSegments: 'There are no passages to display yet.',
  pagination: 'Document pagination',
  previous: 'Previous page',
  next: 'Next page',
  page: (page, count) => `Page ${page} of ${count}`,
  locate: (location) => `Go to ${location}`,
}

export function getDocumentWorkspaceCopy(locale: 'zh-CN' | 'en-US'): DocumentWorkspaceCopy {
  return locale === 'en-US' ? en : zh
}
