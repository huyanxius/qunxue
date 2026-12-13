import { useAppLocale } from '../../i18n/appLocale'
import { cycleLabel, getResearchCycleCopy } from './researchCycleCopy'
import type { ResearchCycleSnapshot } from './researchCycleModel'

export function ResearchCyclePanel({ snapshot }: { snapshot: ResearchCycleSnapshot }) {
  const { locale } = useAppLocale()
  const copy = getResearchCycleCopy(locale)
  const visibleHints = snapshot.reporting_hints.filter((item) => item.status !== 'present')

  return (
    <section className="research-cycle" role="region" aria-label={copy.title}>
      <header>
        <div>
          <strong>{copy.title}</strong>
          <span>{copy.description}</span>
        </div>
        <code title={snapshot.content_hash}>{copy.version(snapshot.version)}</code>
      </header>

      {snapshot.gaps.length ? (
        <div className="research-cycle__gaps">
          {snapshot.gaps.map((gap) => (
            <article key={gap.gap_id}>
              <div className="research-cycle__tags">
                <span>{cycleLabel(copy.destination, gap.destination)}</span>
                <span>{cycleLabel(copy.priority, gap.priority)}</span>
              </div>
              <strong>{gap.description}</strong>
              <p>{gap.suggested_action}</p>
              <small>
                {copy.basis}{cycleLabel(copy.source, gap.source_kind)} {gap.source_id}
                {gap.theory_plan_version ? ` · ${copy.plan(gap.theory_plan_version)}` : ''}
                {` · ${copy.version(snapshot.version)}`}
              </small>
            </article>
          ))}
        </div>
      ) : <p className="research-cycle__empty">{copy.empty}</p>}

      {visibleHints.length ? (
        <details className="research-cycle__reporting">
          <summary>{copy.coverage(visibleHints.length)}</summary>
          <p>{copy.purpose}</p>
          <ul>
            {visibleHints.map((hint) => (
              <li key={`${hint.guideline}:${hint.item_key}`}>
                <strong>{hint.guideline} · {hint.label}</strong>
                <span>{hint.message}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
