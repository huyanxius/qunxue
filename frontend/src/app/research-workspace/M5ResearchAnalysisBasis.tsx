import type { M5ResearchAnalysisBasis as M5ResearchAnalysisBasisData } from '../../api/m5ResearchDelivery'
import { useAppLocale } from '../../i18n/appLocale'
import { getM5ResearchAnalysisBasisCopy } from './m5ResearchAnalysisBasisCopy'

export function M5ResearchAnalysisBasis({
  basis,
}: {
  basis: M5ResearchAnalysisBasisData | null
}) {
  const copy = getM5ResearchAnalysisBasisCopy(useAppLocale().locale)
  const version = basis?.contentHash.replace(/^sha256:/, '').slice(0, 12)

  return (
    <section className="m5-analysis-basis" role="region" aria-label={copy.region}>
      <header>
        <strong>{copy.title}</strong>
        {basis ? (
          <span>{copy.counts(basis.codes.length, basis.memos.length, basis.comparisons.length)}</span>
        ) : null}
      </header>

      {!basis ? <p>{copy.none}</p> : (
        <>
          <div className="m5-analysis-basis__items">
            {basis.codes.map((code) => (
              <div key={code.id}>
                <span>{copy.code}</span>
                <strong>{code.label}</strong>
                <p>{code.definition}</p>
              </div>
            ))}
            {basis.memos.map((memo) => (
              <div key={memo.id}>
                <span>{memo.kindLabel}</span>
                <strong>{memo.title}</strong>
              </div>
            ))}
            {basis.comparisons.map((comparison) => (
              <div key={comparison.id}>
                <span>{copy.comparison}</span>
                <strong>{comparison.title}</strong>
                <p>{comparison.theoryImplication}</p>
              </div>
            ))}
          </div>
          <footer>
            {basis.unavailableAnnotationCount > 0 ? (
              <span>{copy.missing(basis.unavailableAnnotationCount)}</span>
            ) : <span>{copy.traceable}</span>}
            {version ? <span>{copy.version(version)}</span> : null}
          </footer>
        </>
      )}
    </section>
  )
}
