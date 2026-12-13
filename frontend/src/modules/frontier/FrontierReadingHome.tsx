import { useFrontierCopy } from './frontierCopy';
import { BrandLoading } from '../../ui/BrandLoading';
import type { FrontierDataset } from './dataset';
import type { FrontierRecord } from './model';
import type { FrontierPeriodData } from './frontierReadingTypes';

// Only a source-backed question/finding pair qualifies for this reading entry.
// This is a reading aid, not an academic-value score.
export function FrontierFocus({ records, onOpenRecord }: { records: readonly FrontierRecord[]; onOpenRecord: (id: string) => void }) {
  const { reading, page } = useFrontierCopy();
  const focus = records.filter(record => ['lead_only', 'verified_frontier'].includes(record.verification_status) && record.research_question?.trim() && record.findings.some(text => text.trim())).slice(0, 4);
  return <section className="frontier-reading-focus" aria-labelledby="frontier-focus-title">
    <header className="frontier-reading-section"><h2 id="frontier-focus-title">{page.landing.overview}</h2><span>{reading.focus}</span></header>
    <div className="frontier-focus-grid">{focus.map(record => <article className="frontier-focus-story" key={record.id}>
      <small>{record.source_name}</small><h3><button type="button" onClick={() => onOpenRecord(record.id)}>{record.research_question}</button></h3>
      <p>{record.findings.find(text => text.trim())?.match(/^.*?[。！？.!?]/)?.[0].trim() || record.findings.find(text => text.trim())}</p>
      <footer><span>{record.published_at_display}</span><button type="button" aria-label={reading.read(record.title)} onClick={() => onOpenRecord(record.id)}>{record.title} <span aria-hidden="true">↗</span></button></footer>
    </article>)}</div>
    {!focus.length ? <p className="frontier-reading-status">{reading.noFocus}</p> : null}
  </section>;
}

export function FrontierTrends({ data, report, topic, onTopicChange, comparisonYear, onComparisonYearChange, loading, error, onRetry, onOpenRecord }: {
  data: FrontierDataset; report?: FrontierPeriodData | null; topic?: string; onTopicChange?: (key: string) => void;
  comparisonYear?: number | null; onComparisonYearChange?: (year: number | null) => void;
  loading?: boolean; error?: string; onRetry?: () => void; onOpenRecord: (id: string) => void;
}) {
  const { reading: { trends }, page } = useFrontierCopy();
  const complete = report?.comparability === 'complete_common_cohort'
    && Number.isFinite(report.previous_share)
    && Number.isFinite(report.current_share)
    && Number.isFinite(report.delta_pp);
  const choices = data.topics.filter(item => item.stream === 'research' && item.key !== 'uncategorized');
  const sources = report?.cohort_source_ids.map(id => data.sources.find(source => source.id === id)?.name || id).join('、');
  const latestYear = Number(data.asOf.slice(0, 4)) - 1;
  return <section className="frontier-reading-trends" aria-labelledby="frontier-trends-title">
    <header className="frontier-reading-section"><h2 id="frontier-trends-title">{trends.title}</h2><span>{trends.subtitle}</span></header>
    <div className="frontier-trend-controls">
      {onTopicChange && choices.length ? <label><span className="knowledge-ui__visually-hidden">{trends.topic}</span><select aria-label={trends.topic} value={choices.find(item => item.key === topic || item.title === topic)?.key || topic} onChange={event => onTopicChange(event.target.value)}>{choices.map(item => <option key={item.id} value={item.key}>{item.title}</option>)}</select></label> : <strong>{choices.find(item => item.key === topic)?.title || topic || page.landing.topics}</strong>}
      {onComparisonYearChange ? <select aria-label={trends.period} value={comparisonYear ?? 'date'} onChange={event => onComparisonYearChange(event.target.value === 'date' ? null : Number(event.target.value))}>{[latestYear, latestYear - 1].map(year => <option key={year} value={year}>{trends.years(year)}</option>)}<option value="date">{trends.month}</option></select> : null}
    </div>
    {loading ? <BrandLoading compact message={trends.loading} /> : error ? <p role="alert" className="frontier-reading-status">{trends.error}{onRetry ? <button type="button" onClick={onRetry}>{page.retry}</button> : null}</p> : report ? <>
      <p className="frontier-trend-basis">{sources || trends.sources} · {trends.sample}{report.share_basis === 'fixed_issue_sample_common_sources' ? ` · ${trends.weighted}` : ''}</p>
      <p className="frontier-trend-window">{report.previous_window.start}—{report.previous_window.end}<br />{report.current_window.start}—{report.current_window.end}</p>
      {complete ? <div className="frontier-share-comparison"><strong>{(report.previous_share! * 100).toFixed(1)}% → {(report.current_share! * 100).toFixed(1)}%</strong><span>{report.delta_pp! > 0 ? '+' : ''}{trends.delta(report.delta_pp!.toFixed(1))}</span>
        <div className="frontier-share-bars" role="img" aria-label={trends.shares((report.previous_share! * 100).toFixed(1), (report.current_share! * 100).toFixed(1))}><i style={{ width: `${Math.max(0, Math.min(100, report.previous_share! * 100))}%` }} /><i style={{ width: `${Math.max(0, Math.min(100, report.current_share! * 100))}%` }} /></div>
      </div> : <p className="frontier-reading-status">{trends.incomplete}</p>}
      <p className="frontier-trend-counts">{trends.counts(
        report.cohort_previous_count, report.previous_denominator, report.cohort_current_count, report.current_denominator,
      )}</p>
      <details className="frontier-trend-scope"><summary>{trends.scope}</summary>{report.comparison_issue_keys.length ? <p>{report.comparison_issue_keys.join('、')}</p> : null}<p>{trends.method}</p><p>{trends.unclassified(report.classification_coverage.previous.uncategorized, report.classification_coverage.current.uncategorized)}</p><p>{trends.version}{report.method_version} · {report.measurement_version}</p></details>
      <div className="frontier-trend-evidence">{report.evidence_record_ids.flatMap(id => { const record = data.records.find(item => item.id === id); return record && ['lead_only', 'verified_frontier'].includes(record.verification_status) ? [record] : data.partialRecords && !record ? [{ id, title: page.viewRecord(id) }] : []; }).slice(0, 3).map(record => <button key={record.id} type="button" onClick={() => onOpenRecord(record.id)}>{record.title}</button>)}</div>
    </> : <p className="frontier-reading-status">{trends.empty}</p>}
    <small>{trends.caveat}</small>
  </section>;
}
