import { useLayoutEffect, useRef, useState } from 'react'

import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { useAccount } from '../../modules/account'
import {
  continueInitialResearchMaterials,
  isSupportedResearchMaterialFile,
  prepareInitialResearchMaterialSelections,
  type InitialResearchMaterialSelection,
} from '../../modules/research-materials'
import { createMaterialFirstResearchProject } from '../../modules/socio-match-workspace'

const zh = {
  retry: '重试导入材料',
  retrying: '正在继续导入材料…',
  sessionChanged: '登录会话已变更，请在当前账户中重新选择材料。',
  unknownError: '材料暂时无法导入，请重试。',
}
const copyByLocale = {
  'zh-CN': zh,
  'en-US': {
    retry: 'Retry material import',
    retrying: 'Resuming material import…',
    sessionChanged: 'Your sign-in changed. Choose the files again in your current account.',
    unknownError: 'Materials could not be imported. Try again.',
  },
} satisfies Record<AppLocale, typeof zh>

type EntryScope = Readonly<{
  userId: string | null
  sessionId: string | null
  locationKey: string
  conversationId: string | null
  urlTaskId: string | null
  taskId: string | null
}>

type Entry = {
  start: EntryScope
  taskId: string | null
  bound: boolean
  files: readonly InitialResearchMaterialSelection[]
  acknowledged: Set<string>
  run: AbortController | null
}

type EntryView = Readonly<{
  taskId: string | null
  sourceNames: readonly string[]
  busy: boolean
  error: string | null
  recovery: boolean
}>

const emptyView: EntryView = { taskId: null, sourceNames: [], busy: false, error: null, recovery: false }

function sameUnboundRoute(start: EntryScope, current: EntryScope) {
  return current.taskId === null && current.urlTaskId === null && start.locationKey === current.locationKey &&
    start.userId === current.userId && start.sessionId === current.sessionId &&
    start.conversationId === current.conversationId
}

function ownsEntry(entry: Entry, current: EntryScope) {
  if (entry.start.userId !== current.userId || entry.start.sessionId !== current.sessionId ||
    entry.start.conversationId !== current.conversationId) return false
  if (entry.taskId !== null && current.taskId === entry.taskId && current.urlTaskId === entry.taskId) return true
  // Accept the page's own URL handoff, but never reactivate a bound batch on a blank route.
  return !entry.bound && sameUnboundRoute(entry.start, current)
}

export function useNewResearchInitialMaterials({
  userId, locationKey, conversationId, urlTaskId, taskId, onTaskCreated,
}: Omit<EntryScope, 'sessionId'> & { onTaskCreated: (taskId: string) => void }) {
  const { sessionState, verifyCurrentSession } = useAccount()
  const sessionId = sessionState.status === 'authenticated' && sessionState.session.user.userId === userId
    ? sessionState.session.sessionId : null
  const copy = copyByLocale[useAppLocale().locale]
  const scope = useRef<EntryScope>({ userId, sessionId, locationKey, conversationId, urlTaskId, taskId })
  const entryRef = useRef<Entry | null>(null)
  const createRequest = useRef<{ scope: EntryScope; key: string } | null>(null)
  const [view, setView] = useState(emptyView)

  useLayoutEffect(() => {
    const previous = scope.current
    scope.current = { userId, sessionId, locationKey, conversationId, urlTaskId, taskId }
    const entry = entryRef.current
    if (entry && !ownsEntry(entry, scope.current)) {
      entry.run?.abort()
      entryRef.current = null
      setView(emptyView)
    } else if (entry?.taskId && entry.taskId === taskId && entry.taskId === urlTaskId) {
      entry.bound = true
    } else if (!entry && !sameUnboundRoute(previous, scope.current)) {
      setView(emptyView)
    }
    if (createRequest.current && !sameUnboundRoute(createRequest.current.scope, scope.current)) {
      createRequest.current = null
    }
  }, [conversationId, locationKey, sessionId, taskId, urlTaskId, userId])

  useLayoutEffect(() => () => {
    entryRef.current?.run?.abort()
    entryRef.current = null
    createRequest.current = null
  }, [])

  async function runBatch(entry: Entry, isRetry: boolean) {
    if (entryRef.current !== entry || entry.run || !ownsEntry(entry, scope.current)) return
    const run = new AbortController()
    entry.run = run
    const active = () => entryRef.current === entry && !run.signal.aborted && ownsEntry(entry, scope.current)
    setView(current => ({ ...current, busy: true, error: null }))
    try {
      if (isRetry) {
        // No added read on normal upload. Resend private File bytes only after comparing an authenticated start and current session.
        const { sessionId: originalSessionId, userId: originalUserId } = entry.start
        const verified = originalSessionId && originalUserId ? await verifyCurrentSession(run.signal) : null
        if (!active()) return
        if (!verified || verified.sessionId !== originalSessionId || verified.user.userId !== originalUserId) {
          entryRef.current = null
          entry.files = []
          setView({ ...emptyView, error: copy.sessionChanged, recovery: true })
          return
        }
      }
      if (entry.taskId === null) {
        if (!createRequest.current) {
          createRequest.current = {
            scope: entry.start,
            key: `material-entry:${globalThis.crypto?.randomUUID?.() ?? Date.now()}`,
          }
        }
        const created = await createMaterialFirstResearchProject(createRequest.current.key, entry.files[0].file.name)
        if (!active()) return
        entry.taskId = created.taskId
        setView(current => ({ ...current, taskId: created.taskId }))
        onTaskCreated(created.taskId)
      }

      await continueInitialResearchMaterials(entry.taskId, entry.files, entry.acknowledged, run.signal)
      if (!active()) return
      entry.files = []
      setView(current => ({ ...current, busy: false, recovery: false }))
    } catch (cause: unknown) {
      if (!active()) return
      const error = cause instanceof Error ? cause.message : copy.unknownError
      // A project-creation error retains the existing picker and create key, not staged file bytes.
      if (entry.taskId === null) {
        entry.files = []
        entryRef.current = null
      }
      setView(current => ({ ...current, busy: false, error, recovery: entry.taskId !== null }))
    } finally {
      entry.run = null
    }
  }

  function start(files: File[]) {
    if (!files.length || scope.current.taskId || scope.current.urlTaskId || entryRef.current?.run || entryRef.current?.taskId) return
    const unsupported = files.find(file => !isSupportedResearchMaterialFile(file))
    if (unsupported) {
      setView(current => ({
        ...current,
        error: `${unsupported.name} 不是可导入的 PDF、DOCX、TXT 或 Markdown 文件。`,
      }))
      return
    }
    const entry: Entry = {
      start: scope.current,
      taskId: null,
      bound: false,
      files: prepareInitialResearchMaterialSelections(files),
      acknowledged: new Set(),
      run: null,
    }
    entryRef.current = entry
    setView({ ...emptyView, sourceNames: files.map(file => file.name) })
    void runBatch(entry, false)
  }

  function retry() {
    const entry = entryRef.current
    if (entry?.taskId && entry.files.length) void runBatch(entry, true)
  }

  return {
    ...view,
    canRetry: view.recovery && view.taskId !== null,
    retryLabel: copy.retry,
    retryingLabel: copy.retrying,
    start,
    retry,
  }
}
