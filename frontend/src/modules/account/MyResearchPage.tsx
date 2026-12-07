import { BrandLoading } from '../../ui/BrandLoading'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { DotsThreeIcon, TrashIcon } from '@phosphor-icons/react'
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'

import type { MyResearchDeleteDialogProps } from './MyResearchDeleteDialog'

import { deleteMyResearchViaApi } from './accountApi'
import { ResearchEmptyState } from './RecentResearchPanel'
import type { MyResearchItem } from './types'
import { useAppLocale } from '../../i18n/appLocale'
import { researchActionLabel, researchBlockerLabel, researchStageLabel } from './researchLabels'
import { useMyResearchQuery } from './researchTasks'
import { getResearchWorkspaceCopy } from './researchWorkspaceCopy'
import './my-research.css'

function DeleteDialogStatus({ message, cancel, failed = false, onDismiss }: {
  message: string
  cancel: string
  failed?: boolean
  onDismiss(): void
}) {
  const dismiss = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { dismiss.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className="delete-dialog-load" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onDismiss() }
    }}>
      <p role={failed ? 'alert' : 'status'}>{message}</p>
      <button type="button" ref={dismiss} onClick={onDismiss}>{cancel}</button>
    </div>
  )
}

function UnavailableDeleteDialog({ unavailable, cancel, onDismiss, onRestoreFocus }: MyResearchDeleteDialogProps) {
  return <DeleteDialogStatus failed message={unavailable} cancel={cancel} onDismiss={() => {
    onDismiss()
    onRestoreFocus()
  }} />
}

const ResearchDeleteDialog = lazy(() => import('./MyResearchDeleteDialog').catch(
  () => ({ default: UnavailableDeleteDialog }),
))

function formattedDate(value: string, locale: string, unknownTime: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return unknownTime
  return date.toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function MyResearchPage() {
  const { locale } = useAppLocale()
  const { all, nextActionPrefix } = getResearchWorkspaceCopy(locale)
  const queryClient = useQueryClient()
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const emptyRef = useRef<HTMLDivElement>(null)
  const deleteInFlight = useRef(false)
  const deleteStatus = locale === 'en-US'
    ? { loading: 'Opening confirmation…', unavailable: 'Could not open the confirmation. Refresh the page to try again.' }
    : { loading: '正在打开删除确认…', unavailable: '暂时无法打开删除确认。请刷新页面后重试。' }
  const { queryKey: researchQueryKey, query: research } = useMyResearchQuery()
  const deletion = useMutation({
    mutationFn: ({ taskId }: { taskId: string; queryKey: typeof researchQueryKey }) => deleteMyResearchViaApi(taskId),
    onSettled: () => { deleteInFlight.current = false },
    onSuccess: (_data, { taskId, queryKey }) => {
      queryClient.setQueryData<MyResearchItem[]>(
        queryKey,
        (items) => items?.filter((item) => item.taskId !== taskId),
      )
      setPendingDeleteId(null)
      setOpenMenuId(null)
    },
  })

  function restoreDeleteFocus() {
    const trigger = deleteTriggerRef.current
    const next = tableRef.current?.querySelector<HTMLButtonElement>('.research-row__actions > button')
    const startResearch = emptyRef.current?.querySelector<HTMLAnchorElement>('a[href="/research/new"]')
    const target = trigger?.isConnected ? trigger : next ?? startResearch
    target?.focus({ preventScroll: true })
  }

  function dismissDelete() {
    if (!deleteInFlight.current) setPendingDeleteId(null)
  }

  if (research.isPending) {
    return (
      <BrandLoading message={all.loading} />
    )
  }

  if (research.isError) {
    return (
      <div className="research-library-state" role="alert">
        <h2>{all.unavailable}</h2>
        <p>{all.safeToRetry}</p>
        <button
          type="button"
          disabled={research.isFetching}
          onClick={() => research.refetch()}
        >
          {research.isFetching ? all.retrying : all.retry}
        </button>
      </div>
    )
  }

  if (research.data.length === 0) {
    return <div ref={emptyRef} className="my-research-empty"><ResearchEmptyState /></div>
  }

  const pendingDelete = research.data.find((item) => item.taskId === pendingDeleteId)

  return (
    <>
      <div ref={tableRef} className="research-table" role="table" aria-label={all.table}>
        <div className="research-table__header" role="row">
          <span role="columnheader">{all.question}</span>
          <span role="columnheader">{all.stage}</span>
          <span role="columnheader">{all.nextStep}</span>
          <span role="columnheader">{all.updated}</span>
          <span role="columnheader" aria-label={all.actions} />
        </div>
        <div className="research-table__body" role="rowgroup">
          {research.data.map((item) => {
            const menuOpen = openMenuId === item.taskId
            return (
              <article
                className="research-row"
                role="row"
                aria-label={item.phenomenonSummary}
                key={item.taskId}
              >
                <div className="research-row__question" role="cell">
                  <a href={item.entryPath} title={item.phenomenonSummary}>
                    {item.phenomenonSummary}
                  </a>
                  <span>{all.adoptedTheoryCount(item.adoptedTheoryCount)}</span>
                </div>
                <div role="cell">
                  <span className="research-row__stage">{researchStageLabel(item.stageLabel, locale)}</span>
                </div>
                <span className="research-row__next" role="cell">
                  {item.blocker ? (
                    <>
                      <span>{researchBlockerLabel(item.blocker.code, item.blocker.message, locale)}</span>{' '}
                      {item.retry
                        ? <a href={item.retry.method === 'GET' ? item.retry.href : item.entryPath}>{researchActionLabel(item.retry.label, locale)}</a>
                        : <span>{researchActionLabel(item.nextActionLabel, locale)}</span>}
                    </>
                  ) : <>{nextActionPrefix}{researchActionLabel(item.nextActionLabel, locale)}</>}
                </span>
                <time role="cell" dateTime={item.updatedAt}>
                  {formattedDate(item.updatedAt, locale, all.unknownTime)}
                </time>
                <div className="research-row__actions" role="cell">
                  <button
                    type="button"
                    aria-label={all.openActions(item.phenomenonSummary)}
                    aria-expanded={menuOpen}
                    onClick={(event) => {
                      deleteTriggerRef.current = event.currentTarget
                      setOpenMenuId(menuOpen ? null : item.taskId)
                    }}
                  >
                    <DotsThreeIcon size={19} weight="bold" aria-hidden="true" />
                  </button>
                  {menuOpen ? (
                    <div className="research-row__menu" role="menu">
                      <a role="menuitem" href={item.entryPath}>{all.continueResearch}</a>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          deletion.reset()
                          setPendingDeleteId(item.taskId)
                          setOpenMenuId(null)
                        }}
                      >
                        <TrashIcon size={15} weight="regular" aria-hidden="true" />
                        {all.deleteResearch}
                      </button>
                    </div>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      </div>

      {pendingDelete ? (
        <Suspense fallback={<DeleteDialogStatus
          message={deleteStatus.loading}
          cancel={all.cancel}
          onDismiss={() => { dismissDelete(); restoreDeleteFocus() }}
        />}>
          <ResearchDeleteDialog
            name={pendingDelete.phenomenonSummary}
            title={all.deleteTitle}
            description={all.deleteDescription}
            cancel={all.cancel}
            confirm={deletion.isPending ? all.deleting : all.confirmDeletion}
            busy={deletion.isPending}
            error={deletion.isError ? all.deleteFailure : null}
            unavailable={deleteStatus.unavailable}
            presentationSource={tableRef}
            onDismiss={dismissDelete}
            onRestoreFocus={restoreDeleteFocus}
            onConfirm={() => {
              if (deleteInFlight.current) return
              deleteInFlight.current = true
              deletion.mutate({ taskId: pendingDelete.taskId, queryKey: researchQueryKey })
            }}
          />
        </Suspense>
      ) : null}
    </>
  )
}
