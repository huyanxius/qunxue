import { useFrontierCopy } from './frontierCopy';
import "../../styles/selection-controls.css";
import { BrandLoading } from '../../ui/BrandLoading'
import { ArrowLeftIcon, XIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { FrontierDataset, FrontierEvidenceStatement, FrontierTopic } from './dataset'
import type { FrontierRecord, FrontierState } from './model'
import { FrontierSourceFigure } from './FrontierSourceFigure'
import { FrontierTopicTimeline } from './FrontierResearchBrief'

export function TopicHeadline({ topic }: { topic: FrontierTopic }) {
  return <>{topic.researchBrief?.headline || topic.editorialBrief?.title || topic.title}</>
}

export function FrontierTopicRows({ topics, data, selected, onSelect }: {
  topics: readonly FrontierTopic[]; data: FrontierDataset; selected: string; onSelect: (id: string) => void
}) {
  const { page, topic: copy } = useFrontierCopy()
  return <div className="frontier-topic-rows" aria-label={page.landing.topics}>
    {topics.map((topic) => <button key={topic.id} type="button" className="frontier-topic-row" aria-label={copy.analyze(topic.title, topic.stream === 'practice')} aria-current={selected === topic.id ? 'page' : undefined} onClick={() => onSelect(topic.id)}>
      <div className="frontier-topic-row-copy"><span className="frontier-topic-eyebrow">{topic.title} · {topic.stream === 'practice' ? page.kinds.practice : page.kinds.research}</span><h3><TopicHeadline topic={topic} /></h3>
        <p>{topic.researchBrief?.development?.text || topic.editorialBrief?.summary || topic.summary || data.records.find((record) => topic.recordIds.includes(record.id))?.research_question || data.records.find((record) => topic.recordIds.includes(record.id))?.summary}</p>
        <small>{copy.counts(topic.counts.total, topic.sourceIds.length)}</small>
      </div>
      <div className="frontier-topic-row-trend"><FrontierTopicTimeline topic={topic} sources={data.sources} compact /></div>
    </button>)}
  </div>
}

export interface FrontierPagination {
  total: number; hasNextPage: boolean; loading: boolean; error: boolean; onLoadMore: () => void;
}
export function FrontierRecordResults({ records, state, title, onStateChange, onOpenRecord, pagination }: {
  records: readonly FrontierRecord[]; state: FrontierState; title: string; pagination?: FrontierPagination; onStateChange: (state: FrontierState) => void; onOpenRecord: (id: string) => void
}) {
  const { page, topic: copy } = useFrontierCopy()
  return <section className="frontier-latest" aria-labelledby="frontier-latest-title">
    <header className="knowledge-explorer__results-heading"><h2 id="frontier-latest-title">{title}</h2><span>{page.count(pagination?.total ?? records.length)}</span></header>
    {records.length ? <ol className="knowledge-explorer__result-list frontier-record-list">{records.slice(0, state.limit).map((record, index) => <li key={record.id}>
      <span className="knowledge-explorer__result-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
      <article className="frontier-record"><span className="frontier-section-meta">{record.source_name} · {record.published_at_display}</span><h3><button className="knowledge-explorer__result-main" type="button" onClick={() => onOpenRecord(record.id)}><strong>{record.title}</strong></button></h3><p>{record.summary}</p>
        <footer className="knowledge-explorer__result-meta"><small>{record.verification_status === 'practice_signal' ? page.kinds.practice : page.kinds.research}{record.within_preferred_window === false ? ` · ${copy.older}` : ''}</small><button type="button" aria-label={copy.view(record.title)} onClick={() => onOpenRecord(record.id)}>{copy.details}</button></footer>
      </article>
    </li>)}</ol> : <div className="frontier-empty"><h2>{copy.noMatch}</h2><p>{copy.tryAgain}</p><button type="button" onClick={() => onStateChange({ ...state, query: '', source: '', topic: '', kind: 'all', record: '', topicView: 'overview', limit: 6 })}>{copy.showAll}</button></div>}
    {pagination?.error ? <p role="alert">{copy.loadFailure}</p> : null}
    {pagination?.loading ? <BrandLoading compact message={copy.loading} /> : null}
    {pagination ? pagination.hasNextPage || records.length > state.limit ? <button className="knowledge-explorer__load-more" type="button" disabled={pagination.loading} onClick={pagination.onLoadMore}>{pagination.error ? copy.retry : copy.more(Math.min(24, Math.max(0, pagination.total - state.limit)))}</button> : null : records.length > state.limit ? <button className="knowledge-explorer__load-more" type="button" onClick={() => onStateChange({ ...state, limit: Math.min(records.length, state.limit + 24) })}>{copy.more(Math.min(24, records.length - state.limit))}</button> : null}
  </section>
}

function TopicChart({ topic, sources }: { topic: FrontierTopic; sources: FrontierDataset['sources'] }) {
  const { topic: { chart } } = useFrontierCopy()
  const groups = new Map<string, NonNullable<FrontierTopic['issueSeries']>>()
  for (const issue of topic.issueSeries ?? []) {
    if (!issue.coverageComplete || issue.share === null || issue.denominator <= 0) continue
    groups.set(issue.comparisonGroup, [...(groups.get(issue.comparisonGroup) ?? []), issue])
  }
  const issues = [...groups.values()].filter((items) => items.length >= 2).toSorted((a, b) => b.length - a.length)[0]?.toSorted((a, b) => a.publicationMonth.localeCompare(b.publicationMonth))
  const months = topic.monthlySeries?.slice(-12) ?? []
  const points = issues ? issues.map((issue) => ({ label: issue.label, value: issue.share! * 100 })) : months.map((month) => ({ label: month.month, value: month.recordCount }))
  if (!points.length || (!issues && !points.some((point) => point.value))) return null
  const max = issues ? 100 : Math.max(...points.map((point) => point.value), 1)
  const x = (i: number) => 42 + i * 542 / Math.max(1, points.length - 1)
  const y = (value: number) => 158 - value / max * 130
  const path = points.map((point, index) => `${index ? 'L' : 'M'}${x(index)},${y(point.value)}`).join(' ')
  return <section className="frontier-analysis-chart"><header><h3>{issues ? chart.issues : chart.monthly}</h3><span>{issues ? sources.find((source) => source.id === issues[0].sourceId)?.name : chart.byMonth}</span></header>
    <svg viewBox="0 0 610 192" role="img" aria-label={chart.label(topic.title, Boolean(issues))}>
      <title>{points.map((point) => `${point.label}${chart.colon}${issues ? point.value.toFixed(1) + '%' : chart.count(point.value)}`).join(chart.separator)}</title>
      {[0, .5, 1].map((scale) => <g key={scale}><line x1="42" y1={y(max * scale)} x2="584" y2={y(max * scale)} /><text x="32" y={y(max * scale) + 4} textAnchor="end">{Math.round(max * scale)}{issues ? '%' : ''}</text></g>)}
      <path d={path} fill="none" />{points.map((point, i) => <circle key={`${point.label}-${i}`} cx={x(i)} cy={y(point.value)} r="3"><title>{point.label} · {issues ? `${point.value.toFixed(1)}%` : chart.count(point.value)}</title></circle>)}
      {[0, Math.floor((points.length - 1) / 2), points.length - 1].filter((n, i, all) => all.indexOf(n) === i).map((i) => <text key={i} x={x(i)} y="182" textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>{points[i].label}</text>)}
    </svg>
  </section>
}

export function FrontierTopicPanel({ topic, data, records, state, onStateChange, onOpenRecord, onClose, pagination }: {
  topic: FrontierTopic; data: FrontierDataset; records: readonly FrontierRecord[]; state: FrontierState; onStateChange: (state: FrontierState) => void; onOpenRecord: (id: string) => void; onClose: () => void; pagination?: FrontierPagination
}) {
  const { page, topic: copy } = useFrontierCopy()
  const hasSynthesis = Boolean(topic.researchBrief || topic.editorialBrief)
  const view = state.topicView === 'analysis' && !hasSynthesis ? 'sources' : state.topicView ?? 'overview'
  const brief = topic.researchBrief
  const editorial = topic.editorialBrief
  const ids = [...new Set([...(brief?.evidenceRecordIds ?? editorial?.evidenceRecordIds ?? []), ...topic.recordIds])].filter((id) => data.partialRecords || data.records.some((record) => record.id === id))
  const number = new Map(ids.map((id, index) => [id, index + 1]))
  const development = brief?.development ?? (editorial ? { text: editorial.summary, evidenceRecordIds: editorial.evidenceRecordIds } : null)
  const implication = brief?.researchImplication ?? (editorial ? { text: editorial.whyItMatters, evidenceRecordIds: editorial.evidenceRecordIds } : null)
  const sourceCounts = pagination ? Object.entries(topic.sourceDistribution).map(([id, count]) => ({ name: data.sources.find(source => source.id === id)?.name || id, count })).toSorted((a, b) => b.count - a.count) : [...new Set(records.map((record) => record.source_name))].map((name) => ({ name, count: records.filter((record) => record.source_name === name).length })).toSorted((a, b) => b.count - a.count)
  const media = (brief?.evidenceRecordIds ?? editorial?.evidenceRecordIds ?? []).flatMap((id) => data.records.find((record) => record.id === id)?.media ?? []).slice(0, 2)
  const tabs = ([{ id: 'overview', label: copy.tabs.overview }, { id: 'analysis', label: copy.tabs.analysis }, { id: 'sources', label: copy.tabs.sources }] as const).filter((tab) => tab.id !== 'analysis' || hasSynthesis)
  function statement(item: FrontierEvidenceStatement) {
    return <p>{item.text}<span className="frontier-inline-citations">{item.evidenceRecordIds.filter((id) => number.has(id)).map((id) => <button key={id} type="button" aria-label={page.readRecord(number.get(id))} title={data.records.find((record) => record.id === id)?.title} onClick={() => onOpenRecord(id)}>{number.get(id)}</button>)}</span></p>
  }
  function section(title: string, items: FrontierEvidenceStatement[] | undefined): ReactNode {
    return items?.length ? <section className="frontier-analysis-section"><h3>{title}</h3>{items.map((item, i) => <div key={i}>{statement(item)}</div>)}</section> : null
  }
  return <section className="frontier-analysis-panel" aria-label={copy.title(topic.title)}>
    <header className="frontier-panel-top"><button type="button" className="frontier-panel-back" onClick={onClose}><ArrowLeftIcon size={15} />{page.allTopics}</button><span>{topic.stream === 'practice' ? page.kinds.practice : page.kinds.research}</span><button type="button" aria-label={copy.close} onClick={onClose}><XIcon size={17} /></button></header>
    <div className="frontier-panel-heading"><small>{topic.title}</small><h1><TopicHeadline topic={topic} /></h1><p>{copy.counts(topic.counts.total, topic.sourceIds.length)}</p></div>
    <div role="tablist" aria-label={copy.views} className="frontier-view-controls qx-selection-control">{tabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`frontier-tab-${tab.id}`} aria-selected={view === tab.id} aria-controls="frontier-topic-content" tabIndex={view === tab.id ? 0 : -1} onClick={() => onStateChange({ ...state, topicView: tab.id })} onKeyDown={(event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; onStateChange({ ...state, topicView: tabs[next].id }); event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus() }}>{tab.label}</button>)}</div>
    <div id="frontier-topic-content" role="tabpanel" aria-labelledby={`frontier-tab-${view}`} className="frontier-panel-content" key={`${topic.id}:${view}`}>
      {view === 'overview' ? <>
        {development ? <div className="frontier-panel-summary">{statement(development)}</div> : null}
        <TopicChart topic={topic} sources={data.sources} />
        <div className="frontier-overview-columns"><section className="frontier-source-distribution"><h3>{copy.sources}</h3>{sourceCounts.slice(0, 6).map((source) => <div key={source.name}><span>{source.name}</span><i style={{ width: `${source.count / Math.max(sourceCounts[0].count, 1) * 100}%` }} /><b>{source.count}</b></div>)}</section>
          {implication ? <section className="frontier-overview-implication"><h3>{copy.takeaway}</h3>{statement(implication)}</section> : null}</div>
        {section(copy.consensus, brief?.consensus)}
        {hasSynthesis ? <button type="button" className="frontier-analysis-open" onClick={() => onStateChange({ ...state, topicView: 'analysis' })}>{copy.open}</button> : null}
        {media.length ? <section className="frontier-research-figures"><h3>{copy.figures}</h3>{media.map((item) => <FrontierSourceFigure key={item.url} media={item} />)}</section> : null}
      </> : view === 'analysis' ? <article className="frontier-synthesis">
        {section(copy.progress, development ? [development] : [])}{section(copy.consensus, brief?.consensus)}{section(copy.differences, brief?.differences)}{section(copy.methods, brief?.methods)}{section(copy.takeaway, implication ? [implication] : [])}
        {brief?.priorityReads.length ? <section className="frontier-analysis-section"><h3>{copy.recommendations}</h3><ol className="frontier-priority-reads">{brief.priorityReads.map((read) => { const record = data.records.find((item) => item.id === read.recordId); return record || data.partialRecords ? <li key={read.recordId}><button type="button" onClick={() => onOpenRecord(read.recordId)}>{record?.title || page.readRecord(number.get(read.recordId))}</button><p>{read.reason}</p></li> : null })}</ol></section> : null}
        {!development && !implication ? <FrontierRecordResults records={records} state={state} title={copy.related} pagination={pagination} onStateChange={onStateChange} onOpenRecord={onOpenRecord} /> : null}
      </article> : <><div className="frontier-panel-source-filter"><select aria-label={page.pickSource} value={pagination ? data.sources.find(source => source.id === state.source || source.name === state.source)?.id || state.source : state.source} onChange={(event) => onStateChange({ ...state, source: event.target.value, limit: 6 })}><option value="">{page.allSources}</option>{pagination ? data.sources.filter(source => topic.sourceIds.includes(source.id)).map(source => <option key={source.id} value={source.id}>{source.name}</option>) : [...new Set(data.records.filter(record => topic.recordIds.includes(record.id)).map(record => record.source_name))].map(name => <option key={name}>{name}</option>)}</select>{state.query || state.source ? <button type="button" onClick={() => onStateChange({ ...state, query: "", source: "", limit: 6 })}>{page.clear}</button> : null}</div><FrontierRecordResults records={records} state={state} title={page.results} pagination={pagination} onStateChange={onStateChange} onOpenRecord={onOpenRecord} /></>}
    </div>
  </section>
}
