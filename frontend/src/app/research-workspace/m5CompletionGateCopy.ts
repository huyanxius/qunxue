import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  kicker: '完成检查',
  heading: '交付前门禁',
  ready: '可以完成',
  checksRemaining: (count: number) => `${count} 项待处理`,
  unmet: '尚未满足的条件',
  confirm: '完成研究',
  completed: '研究已完成',
  versionConfirmed: '文稿版本已确认',
  waitingForChecks: '等待最新检查',
  checking: '正在等待本版的最新完成检查。',
  verificationFailed: '文稿已确认，但还没有核对交付状态。',
  verificationDraftFailed: '暂时无法核对当前草稿的交付状态。',
  verificationOutdated: '交付状态和当前文稿的版本不一致，请重新检查。',
  recheck: '重新检查交付状态',
  confirmedBlocked: '文稿版本已确认。完成其余检查后，才可导出正式成果包。',
  done: '研究已完成，正式成果包现已可以导出。',
  saving: '正在保存当前修改，保存完成后才能提交。',
  unsaved: '请先保存当前修改，再检查完成条件。',
  failed: '完成研究失败，请重试。',
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    kicker: 'Completion check',
    heading: 'Delivery requirements',
    ready: 'Ready to complete',
    checksRemaining: (count: number) => `${count} ${count === 1 ? 'check' : 'checks'} remaining`,
    unmet: 'Unmet requirements',
    confirm: 'Complete research',
    completed: 'Research complete',
    versionConfirmed: 'Document version confirmed',
    waitingForChecks: 'Waiting for delivery checks',
    checking: 'Waiting for the latest delivery checks for this version.',
    verificationFailed: 'The document is confirmed, but delivery requirements could not be verified.',
    verificationDraftFailed: 'The current draft’s delivery requirements could not be verified.',
    verificationOutdated: 'The delivery status is for a different document version. Recheck this version.',
    recheck: 'Recheck delivery status',
    confirmedBlocked: 'The document version is confirmed. Finish the remaining checks before exporting the final package.',
    done: 'Research is complete. You can now export the final package.',
    saving: 'Saving your changes. You can complete the research once they are saved.',
    unsaved: 'Save your changes before checking the completion requirements.',
    failed: 'Could not complete the research. Try again.',
  },
} satisfies Record<AppLocale, typeof zh>

export function getM5CompletionGateCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
