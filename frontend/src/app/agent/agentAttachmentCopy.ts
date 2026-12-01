import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  status: {
    ocrRequired: '需要 OCR',
    transcriptionUnavailable: '未配置转写',
    transcriptionRequired: '等待转写',
    queued: '等待解析',
    failed: '解析失败',
    processing: '处理中',
  },
  errors: {
    libraryUnavailable: '研究材料暂时无法加载。',
    limit: '每轮最多附加 20 份研究材料。',
    unsupportedFormat: (filename: string) => `不支持“${filename}”的文件格式。`,
    uploadFailed: '研究材料上传失败。',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    status: {
      ocrRequired: 'OCR required',
      transcriptionUnavailable: 'Transcription unavailable',
      transcriptionRequired: 'Transcription required',
      queued: 'Queued',
      failed: 'Failed',
      processing: 'Processing',
    },
    errors: {
      libraryUnavailable: 'Research materials are unavailable.',
      limit: 'You can attach up to 20 research materials per turn.',
      unsupportedFormat: (filename: string) => `The file type for “${filename}” is not supported.`,
      uploadFailed: 'Research material upload failed.',
    },
  },
} satisfies Record<AppLocale, typeof zh>

export type AgentAttachmentErrorCopy = Readonly<typeof zh.errors>

export function getAgentAttachmentCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
