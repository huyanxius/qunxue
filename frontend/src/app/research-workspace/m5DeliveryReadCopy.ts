import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  loading: '正在恢复 M5 研究交付…',
  unavailable: '研究交付状态暂时无法加载',
  guidance: '可以重新加载交付状态，文稿会保持打开。',
  retry: '重新加载',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    loading: 'Loading research delivery status…',
    unavailable: 'Could not load the research delivery status',
    guidance: 'Retry this check. Your manuscript stays open.',
    retry: 'Reload delivery status',
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5DeliveryReadCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
