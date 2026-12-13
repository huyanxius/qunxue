import { useFrontierCopy } from './frontierCopy';
import { useState } from 'react'
import type { FrontierCorpusDistribution, FrontierDataset, FrontierEvidenceStatement } from './dataset'
import { hasCompleteCorpusOverview } from './corpusOverview'
import './frontier-corpus-overview.css'

function EvidenceStatement({ statement, numbers, data, onOpenRecord }: {
  statement: FrontierEvidenceStatement; numbers: Map<string, number>; data: FrontierDataset; onOpenRecord: (id: string) => void
}) {
  const { page, topic: { corpus: copy } } = useFrontierCopy()
  const [expanded, setExpanded] = useState(false)
  const records = statement.evidenceRecordIds.flatMap((id) => {
    if (!numbers.has(id)) return []
    const record = data.records.find((item) => item.id === id)
    return record ? [record] : data.partialRecords ? [{ id, title: page.viewRecord(numbers.get(id) ?? id), source_name: '', published_at_display: '' }] : []
  })
  return <div className="frontier-corpus-statement"><p>{statement.text}<span className="frontier-inline-citations">{records.slice(0, 3).map((record) => <button key={record.id} type="button" aria-label={page.readRecord(numbers.get(record.id))} title={record.title} onClick={() => onOpenRecord(record.id)}>{numbers.get(record.id)}</button>)}{records.length > 3 ? <button type="button" aria-expanded={expanded} aria-label={copy.expand(records.length)} onClick={() => setExpanded(!expanded)}>{copy.show(records.length)}</button> : null}</span></p>
    {expanded ? <ol className="frontier-corpus-evidence">{records.map((record) => <li key={record.id}><button type="button" onClick={() => onOpenRecord(record.id)}>{record.title}</button><small>{record.source_name} · {record.published_at_display}</small></li>)}</ol> : null}
  </div>
}

function Distribution({ title, items, data, onOpenRecord, onRequestRecords }: { title: string; items: FrontierCorpusDistribution[]; data: FrontierDataset; onOpenRecord: (id: string) => void; onRequestRecords?: (ids: string[]) => void }) {
  const { page } = useFrontierCopy()
  const rows = items.filter((item) => item.count > 0)
  if (!rows.length) return null
  const max = Math.max(...rows.map((row) => row.count))
  return <section className="frontier-corpus-distribution"><h3>{title}</h3>{rows.slice(0, 8).map((row) => <details key={row.key} onToggle={event => { if (event.currentTarget.open) onRequestRecords?.(row.recordIds); }}><summary><span>{row.label}</span><i style={{ width: `${row.count / max * 100}%` }} /><b>{row.count}</b></summary>
    <ol className="frontier-corpus-evidence">{row.recordIds.flatMap((id) => { const record = data.records.find((item) => item.id === id); return record ? [record] : data.partialRecords ? [{ id, title: page.viewRecord(id) }] : [] }).map((record) => <li key={record.id}><button type="button" onClick={() => onOpenRecord(record.id)}>{record.title}</button></li>)}</ol>
  </details>)}</section>
}

export function FrontierCorpusOverview({ data, onOpenRecord, onRequestRecords }: { data: FrontierDataset; onOpenRecord: (id: string) => void; onRequestRecords?: (ids: string[]) => void }) {
  const { topic } = useFrontierCopy()
  const copy = topic.corpus
  if (!hasCompleteCorpusOverview(data)) return null
  const corpus = data.corpusOverview!
  const overview = corpus.overview!
  const covered = new Set(overview.scope.coverageRecordIds)
  const citedIds = [...new Set(overview.sections.flatMap((section) => section.statements.flatMap((statement) => statement.evidenceRecordIds)))].filter((id) => covered.has(id))
  const numbers = new Map(citedIds.map((id, index) => [id, index + 1]))
  const stats = corpus.statistics
  const years = stats.yearDistribution.map((item) => item.label).filter((label) => /^\d{4}$/.test(label)).sort()
  const sectionLabels: Record<string, string> = copy.sections
  return <section className="frontier-corpus" aria-labelledby="frontier-corpus-title">
    <h2 id="frontier-corpus-title" className="knowledge-ui__visually-hidden">{copy.title}</h2>
    <header className="frontier-corpus-heading"><div><h3>{overview.headline}</h3><p>{copy.counts(overview.scope.analyzedRecordCount, overview.scope.sourceCount)}{years.length ? ` · ${years[0]}—${years.at(-1)}` : ''}</p></div></header>
    <p className="frontier-corpus-summary">{overview.summary}</p>
    <nav className="frontier-corpus-nav qx-selection-control" aria-label={copy.navigation}>{overview.sections.filter((section) => section.statements.length).map((section) => <button key={section.id} type="button" onClick={() => {
      const target = document.getElementById(`corpus-${section.id}`);
      const scroller = target?.closest<HTMLElement>('.frontier-scroll');
      if (target && scroller) scroller.scrollTo({ top: scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16 });
    }}>{sectionLabels[section.id] || section.title}</button>)}</nav>
    <div className="frontier-corpus-layout">
      <article className="frontier-corpus-report">
        {overview.sections.filter((section) => section.statements.length).map((section) => <section className="frontier-corpus-section" key={section.id} aria-labelledby={`corpus-${section.id}`}><h4 id={`corpus-${section.id}`}>{section.title}</h4>{section.statements.map((statement, index) => <EvidenceStatement key={index} statement={statement} numbers={numbers} data={data} onOpenRecord={onOpenRecord} />)}</section>)}
      </article>
      <aside className="frontier-corpus-statistics" aria-label={copy.distribution}>
        <Distribution title={copy.mainTopics} items={stats.topicDistribution.filter((item) => !["uncategorized", "unclassified"].includes(item.key))} data={data} onOpenRecord={onOpenRecord} onRequestRecords={onRequestRecords} />
        <Distribution title={copy.years} items={stats.yearDistribution.toSorted((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))} data={data} onOpenRecord={onOpenRecord} onRequestRecords={onRequestRecords} />
        <Distribution title={topic.sources} items={stats.sourceDistribution} data={data} onOpenRecord={onOpenRecord} onRequestRecords={onRequestRecords} />
        {stats.practiceCount > 0 ? <p className="frontier-corpus-practice">{copy.practice(stats.practiceCount)}</p> : null}
      </aside>
    </div>
  </section>
}
