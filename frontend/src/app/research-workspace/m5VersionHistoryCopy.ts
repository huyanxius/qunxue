import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  kicker: '版本记录',
  heading: '可恢复历史',
  loading: '其他历史版本还未加载。',
  unavailable: '其他历史版本暂时无法加载。',
  reload: '重新加载版本历史',
  version: (version: number) => `第 ${version} 版`,
  current: '当前版本',
  confirmed: '正式版',
  restoredFrom: (version: number) => `由第 ${version} 版恢复`,
  restore: (version: number) => `恢复第 ${version} 版`,
  restored: (version: number) => `已从第 ${version} 版创建新的可编辑版本。`,
  failed: '版本恢复失败，请重试。',
  actor: { you: '你', agent: 'Agent 建议（已接受）' },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    kicker: 'Version records',
    heading: 'Restorable versions',
    loading: 'Earlier versions have not loaded yet.',
    unavailable: 'Earlier versions could not be loaded.',
    reload: 'Reload version history',
    version: (version: number) => `Version ${version}`,
    current: 'Current version',
    confirmed: 'Final version',
    restoredFrom: (version: number) => `Restored from version ${version}`,
    restore: (version: number) => `Restore version ${version}`,
    restored: (version: number) => `Created a new editable version from version ${version}.`,
    failed: 'Could not restore the version. Try again.',
    actor: { you: 'You', agent: 'Accepted Agent suggestion' },
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5VersionHistoryCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
