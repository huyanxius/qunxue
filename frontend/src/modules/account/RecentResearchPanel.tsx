import { BrandLoading } from '../../ui/BrandLoading'
import type { ComponentType, PropsWithChildren, ReactNode } from 'react'
import { ArrowRightIcon, TrayIcon } from '@phosphor-icons/react'

import { type AppLocale, useAppLocale } from '../../i18n/appLocale'
import { researchActionLabel, researchBlockerLabel, researchStageLabel } from './researchLabels'
import { useMyResearchQuery } from './researchTasks'
import { getResearchWorkspaceCopy } from './researchWorkspaceCopy'
import './recent-research.css'

type LinkAdapterProps = PropsWithChildren<{
  className?: string
  href: string
}>

function AnchorLink({ children, ...props }: LinkAdapterProps) {
  return <a {...props}>{children}</a>
}

export function ResearchEmptyState({
  LinkComponent = AnchorLink,
  intro,
}: {
  LinkComponent?: ComponentType<LinkAdapterProps>
  intro?: ReactNode
}) {
  const { locale } = useAppLocale()
  const { empty } = getResearchWorkspaceCopy(locale)
  return (
    <>
      {intro}
      <section className={`recent-research recent-research--empty${intro ? ' recent-research--with-intro' : ''}`}>
        <span className="recent-research__empty-icon" aria-hidden="true">
          <TrayIcon size={21} weight="regular" />
        </span>
        <h2>{empty.title}</h2>
        <p>{empty.body}</p>
        <LinkComponent className="primary-action" href="/research/new">
          {empty.start}
        </LinkComponent>
      </section>
    </>
  )
}

function relativeUpdate(value: string, locale: AppLocale) {
  const { recent } = getResearchWorkspaceCopy(locale)
  const updated = new Date(value)
  if (Number.isNaN(updated.getTime())) return recent.recentlyUpdated
  return recent.updatedAt(updated.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }))
}

export function RecentResearchPanel({
  LinkComponent = AnchorLink,
  emptyIntro,
}: {
  LinkComponent?: ComponentType<LinkAdapterProps>
  emptyIntro?: ReactNode
}) {
  const { locale } = useAppLocale()
  const { recent, nextActionPrefix } = getResearchWorkspaceCopy(locale)
  const { query: research } = useMyResearchQuery()

  if (research.isPending) {
    return (
      <BrandLoading message={recent.loading} />
    )
  }

  if (research.isError) {
    return (
      <section className="recent-research recent-research--error" role="alert">
        <p className="recent-research__label">{recent.label}</p>
        <h2>{recent.unavailable}</h2>
        <p>{recent.safeToReload}</p>
        <button
          type="button"
          disabled={research.isFetching}
          onClick={() => research.refetch()}
        >
          {research.isFetching ? recent.reloading : recent.reload}
        </button>
      </section>
    )
  }

  const recentItems = research.data.slice(0, 4)
  if (recentItems.length === 0) {
    return <ResearchEmptyState LinkComponent={LinkComponent} intro={emptyIntro} />
  }

  return (
    <section className="recent-research recent-research--ready">
      <ul className="recent-research__list">
        {recentItems.map((item) => (
          <li key={item.taskId}>
            <LinkComponent
              className="recent-research__task"
              href={item.retry?.method === 'GET' ? item.retry.href : item.entryPath}
            >
              <span className="recent-research__stage">{researchStageLabel(item.stageLabel, locale)}</span>
              <strong>{item.phenomenonSummary}</strong>
              <span className="recent-research__next">
                {item.blocker ? (
                  <>
                    <span>{researchBlockerLabel(item.blocker.code, item.blocker.message, locale)}</span>{' '}
                    <span>{researchActionLabel(item.nextActionLabel, locale)}</span>
                  </>
                ) : <>{nextActionPrefix}{researchActionLabel(item.nextActionLabel, locale)}</>}
              </span>
              <span className="recent-research__task-meta">
                {relativeUpdate(item.updatedAt, locale)}
                <ArrowRightIcon size={16} weight="regular" aria-hidden="true" />
              </span>
            </LinkComponent>
          </li>
        ))}
      </ul>
    </section>
  )
}
