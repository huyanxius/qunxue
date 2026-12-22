import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  region: '项目归档与交换',
  title: '研究归档',
  description: '保存研究证据链、跨工具交换与审计记录。',
  exportTitle: '完整研究归档',
  exportDescription: 'BagIt 校验包、QDPX、原生恢复 JSON、损失报告、审计与文稿成果。',
  exportPrivacy: '归档可能包含原始材料和可识别受访者的信息。分享前请核对授权范围。',
  exportPending: '正在归档…',
  exportAction: '导出研究归档',
  previewTitle: 'QDPX 导入预览',
  previewDescription: '按官方 XSD 校验并清点项目内容。若使用此处导出的完整归档 ZIP，先解压，再选择 data/exchange/project.qdpx。此操作只预览，不合并、重绑或写入当前研究。',
  previewPending: '正在校验…',
  previewAction: '选择 QDPX 文件',
  exportedNotice: (losses: number, blocking: number) =>
    `归档已生成：${losses} 项交换损失，其中 ${blocking} 项阻断； 完整说明已写入归档。`,
  sources: '材料',
  codes: '编码',
  memos: '备忘',
  cases: '案例',
  previewNotice: '只完成校验与预览，未写入当前研究。',
  auditTitle: '交换审计',
  auditPending: '正在读取审计记录…',
  auditEmpty: '还没有项目交换记录。',
  objectVersion: (version: string | null) => `对象版本 ${version ?? '—'}`,
  auditError: '审计记录暂时无法加载。',
  exportError: '研究归档导出失败。',
  previewError: 'QDPX 文件校验失败。',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    region: 'Project archive and exchange',
    title: 'Research archive',
    description: 'Preserve the chain of research evidence, exchange data with other tools, and keep an audit trail.',
    exportTitle: 'Complete research archive',
    exportDescription: 'BagIt package, QDPX, native recovery JSON, loss report, audit trail, and research documents.',
    exportPrivacy: 'The archive may include original files and information that identifies participants. Check consent before sharing.',
    exportPending: 'Creating archive…',
    exportAction: 'Export research archive',
    previewTitle: 'QDPX import preview',
    previewDescription: 'Validate against the official XSD and list the project contents. If you exported a full archive here, unzip it and choose data/exchange/project.qdpx. This preview does not merge, relink, or write to the current study.',
    previewPending: 'Validating…',
    previewAction: 'Choose QDPX file',
    exportedNotice: (losses: number, blocking: number) =>
      `Archive created: ${losses} exchange ${losses === 1 ? 'loss' : 'losses'}, ${blocking} blocking. See the archive for details.`,
    sources: 'Materials',
    codes: 'Codes',
    memos: 'Memos',
    cases: 'Cases',
    previewNotice: 'Validation and preview only. No changes were made to the current study.',
    auditTitle: 'Exchange audit',
    auditPending: 'Loading audit records…',
    auditEmpty: 'No exchanges recorded for this study yet.',
    objectVersion: (version: string | null) => `Object version ${version ?? '—'}`,
    auditError: 'Audit records could not be loaded.',
    exportError: 'The research archive could not be exported.',
    previewError: 'The QDPX file could not be validated.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getResearchArchiveCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
