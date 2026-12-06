import type { AppLocale } from '../../i18n/appLocale'

const zh = {
  toolbar: {
    documentRegion: '研究文档节点',
    reviewed: '已审阅',
    waitingOnDraft: '保存未完成，草稿仍在本标签页',
    saving: '正在保存…',
    unsaved: '有未保存更改',
    export: '导出',
    exportLabel: '导出研究文档',
    markdown: '下载 Markdown',
    docx: '下载 DOCX',
    pdf: '打印或另存 PDF',
    audit: '下载审计 JSON',
    docxFailed: '未能下载 DOCX。请保存修改，刷新页面后重试。',
    bibliographyFailed: '未能加载引用排版组件。请保存修改，刷新页面后重试。',
    exportFailure: {
      versionUnavailable: '无法导出此版本。请刷新文稿并检查确认状态及完成条件，再试一次。',
      requestFailed: '未能导出文稿。请稍后再试。',
    },
    exportRequestReference: (id: string) => `请求编号：${id}`,
    confirm: '确认版本',
    confirmed: '已确认',
    confirmationFailure: {
      evidence: '未能确认此版本。请检查关键判断的引用，补充可用来源或标明证据缺口；有不可用材料时，请更换来源或移除该引用。',
      unavailable: '无法确认此版本。请检查登录状态或访问权限后再试。',
      failed: '未能确认此版本。请查看当前文稿和完成检查后再试。',
    },
    researchMethods: '制定研究方法',
    collapse: '收起',
  },
  history: {
    title: (count?: number) => count === undefined ? '版本与恢复' : `版本与恢复（${count}）`,
    loading: '正在读取历史版本…',
    unavailable: '暂时无法读取历史版本。',
    current: '当前版本',
    restore: '恢复',
    restoreConflict: '未恢复：文稿已更新。请查看最新版本后再试。',
    restoreFailed: '未能恢复该版本。请检查访问权限或稍后再试。',
  },
  proposals: {
    title: 'Agent 修订建议',
    confirmBeforeWrite: '修改只会在你确认后写入正文',
    base: (version: number | null) => version === null ? '建议基线 v新建' : `建议基线 v${version}`,
    conflict: (currentVersion?: number) => currentVersion === undefined
      ? '暂无法读取当前文稿版本，不能核对建议基线。'
      : `当前文稿已是 v${currentVersion}，建议基线发生冲突。`,
    diffLabel: (title: string) => `${title}局部差异`,
    accept: '接受局部修改',
    reject: '拒绝建议',
    compareCurrent: '按当前版本重新比较',
  },
  theoryConfirmation: {
    confirmEmbedded: '确认理论方案',
    confirmStandalone: '确认理论方案，进入 M5',
    continueInWriting: '确认后，在工具栏选择「文稿」继续。',
  },
}

const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    toolbar: {
      documentRegion: 'Research document',
      reviewed: 'Reviewed',
      waitingOnDraft: 'Not saved yet. Your draft is still in this tab.',
      saving: 'Saving…',
      unsaved: 'Unsaved changes',
      export: 'Export',
      exportLabel: 'Export research document',
      markdown: 'Download Markdown',
      docx: 'Download DOCX',
      pdf: 'Print or save as PDF',
      audit: 'Download audit JSON',
      docxFailed: 'Could not download the DOCX. Save your changes, refresh, and try again.',
      bibliographyFailed: 'Could not load the citation formatter. Save your changes, refresh, and try again.',
      exportFailure: {
        versionUnavailable: 'This version could not be exported. Refresh the document, review its confirmation status and completion checks, then try again.',
        requestFailed: 'Could not export the document. Please try again later.',
      },
      exportRequestReference: (id: string) => `Request ID: ${id}`,
      confirm: 'Confirm version',
      confirmed: 'Confirmed',
      confirmationFailure: {
        evidence: 'Could not confirm this version. Review citations for key claims, add available sources or mark evidence gaps, and replace or remove any unavailable citations.',
        unavailable: 'Could not confirm this version. Check that you’re signed in and have access, then try again.',
        failed: 'Could not confirm this version. Review the current document and its completion checks before retrying.',
      },
      researchMethods: 'Research methods',
      collapse: 'Collapse',
    },
    history: {
      title: (count?: number) => count === undefined ? 'Version history' : `Version history (${count})`,
      loading: 'Loading version history…',
      unavailable: 'Could not load version history.',
      current: 'Current version',
      restore: 'Restore',
      restoreConflict: 'Version not restored: the document has been updated. Review the latest version before retrying.',
      restoreFailed: 'Could not restore this version. Check your access or try again later.',
    },
    proposals: {
      title: 'Agent revision suggestions',
      confirmBeforeWrite: 'Changes are applied only after you confirm.',
      base: (version: number | null) => version === null ? 'New draft' : `Based on v${version}`,
      conflict: (currentVersion?: number) => currentVersion === undefined
        ? 'The current document version is unavailable.'
        : `The document is now v${currentVersion}, which differs from the suggestion’s base.`,
      diffLabel: (title: string) => `Changes to ${title}`,
      accept: 'Accept changes',
      reject: 'Reject suggestion',
      compareCurrent: 'Compare again',
    },
    theoryConfirmation: {
      confirmEmbedded: 'Confirm theory plan',
      confirmStandalone: 'Confirm theory plan and continue to M5',
      continueInWriting: 'After confirming, choose Writing in the toolbar to continue.',
    },
  },
} satisfies Record<AppLocale, typeof zh>

// Interface copy follows the app locale, never the document's citation locale.
export function getResearchDocumentWorkbenchCopy(locale: AppLocale) {
  return copyByLocale[locale]
}
