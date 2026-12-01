import { BrandLoading } from '../../ui/BrandLoading'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { DotsThreeIcon, TrashIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import { deleteMyResearchViaApi } from './accountApi'
import { ResearchEmptyState } from './RecentResearchPanel'
import type { MyResearchItem } from './types'
import { useAppLocale } from '../../i18n/appLocale'
import { researchActionLabel, researchBlockerLabel, researchStageLabel } from './researchLabels'
import { useMyResearchQuery } from './researchTasks'
import { getResearchWorkspaceCopy } from './researchWorkspaceCopy'
import './my-research.css'

const dialogFocusableSelector = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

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
  const deleteDialogRef = useRef<HTMLElement | null>(null)
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null)
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const { queryKey: researchQueryKey, query: research } = useMyResearchQuery()
  const deletion = useMutation({
    mutationFn: ({ taskId }: { taskId: string; queryKey: typeof researchQueryKey }) => deleteMyResearchViaApi(taskId),
    onSuccess: (_data, { taskId, queryKey }) => {
      queryClient.setQueryData<MyResearchItem[]>(
        queryKey,
        (items) => items?.filter((item) => item.taskId !== taskId),
      )
      setPendingDeleteId(null)
      setOpenMenuId(null)
    },
  })

  useEffect(() => {
    if (!pendingDeleteId) return undefined

    deleteCancelRef.current?.focus()
    function handleDialogKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPendingDeleteId(null)
        return
      }
      if (event.key !== 'Tab') return

      const dialog = deleteDialogRef.current
      if (!dialog) return
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(dialogFocusableSelector),
      )
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleDialogKeyDown)
    return () => {
      document.removeEventListener('keydown', handleDialogKeyDown)
      if (deleteTriggerRef.current && document.contains(deleteTriggerRef.current)) {
        deleteTriggerRef.current.focus()
      }
    }
  }, [pendingDeleteId])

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
    return <ResearchEmptyState />
  }

  const pendingDelete = research.data.find((item) => item.taskId === pendingDeleteId)

  return (
    <>
      <div className="research-table" role="table" aria-label={all.table}>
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
        <div className="delete-dialog-backdrop">
          <section
            className="delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-research-title"
            aria-describedby="delete-research-description"
            ref={deleteDialogRef}
            tabIndex={-1}
          >
            <span className="delete-dialog__icon" aria-hidden="true">
              <TrashIcon size={19} weight="regular" />
            </span>
            <h2 id="delete-research-title">{all.deleteTitle}</h2>
            <p className="delete-dialog__question">{pendingDelete.phenomenonSummary}</p>
            <p id="delete-research-description">{all.deleteDescription}</p>
            {deletion.isError ? (
              <p className="delete-dialog__error" role="alert">{all.deleteFailure}</p>
            ) : null}
            <div className="delete-dialog__actions">
              <button
                type="button"
                disabled={deletion.isPending}
                ref={deleteCancelRef}
                onClick={() => setPendingDeleteId(null)}
              >
                {all.cancel}
              </button>
              <button
                className="delete-dialog__confirm"
                type="button"
                disabled={deletion.isPending}
                onClick={() => deletion.mutate({ taskId: pendingDelete.taskId, queryKey: researchQueryKey })}
              >
                {deletion.isPending ? all.deleting : all.confirmDeletion}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  )
}
