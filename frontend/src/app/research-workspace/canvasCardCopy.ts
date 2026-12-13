import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  edit: '编辑卡片',
  title: '标题',
  summary: '说明',
  evidence: '引用保留；改写后的判断需要重新验证。',
  save: '保存修改',
  cancel: '取消',
  saving: '正在保存…',
  reload: '载入最新版本，保留草稿',
  reloading: '正在载入…',
  saved: '已保存，等待进一步验证。',
  reloaded: '已载入最新原文。请与下面的草稿核对后再保存。',
  saveFailed: '保存失败，请重试。',
  reloadFailed: '载入失败，草稿仍保留。',
  missing: '无法核对这张卡片的最新原文。草稿仍保留。',
  suggestion: 'Agent 修改建议',
  awaitingReview: 'Agent 建议 · 等待你确认',
  review: '核对并采纳',
  dismiss: '暂不采纳',
}

const byLocale = {
  'zh-CN': zh,
  'en-US': {
    edit: 'Edit card',
    title: 'Title',
    summary: 'Description',
    evidence: 'Citations stay attached. Check the revised claim again before relying on it.',
    save: 'Save changes',
    cancel: 'Cancel',
    saving: 'Saving…',
    reload: 'Load latest and keep draft',
    reloading: 'Loading…',
    saved: 'Saved. The revised claim still needs verification.',
    reloaded: 'Latest text loaded. Compare it with your draft before saving again.',
    saveFailed: 'Could not save. Try again.',
    reloadFailed: 'Could not load the latest text. Your draft is still here.',
    missing: 'Could not match this card to the latest text. Your draft is still here.',
    suggestion: 'Agent revision suggestion',
    awaitingReview: 'Agent suggestion · Awaiting your review',
    review: 'Review in editor',
    dismiss: 'Not now',
  },
} satisfies Record<AppLocale, typeof zh>

export function getCanvasCardCopy(locale: AppLocale) {
  return byLocale[locale]
}
