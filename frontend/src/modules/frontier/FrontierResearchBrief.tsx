import { useFrontierCopy } from './frontierCopy';
import { FrontierSourceFigure } from './FrontierSourceFigure'
import { ArrowRightIcon } from '@phosphor-icons/react'
import type { FrontierEvidenceStatement, FrontierTopic, FrontierIssue, FrontierResearchBrief as ResearchBrief } from './dataset'
import type { FrontierRecord } from './model'

interface BriefProps {
  topic: FrontierTopic
  records: readonly FrontierRecord[]
  featured?: boolean
  expanded?: boolean
  onOpenTopic: (topicId: string) => void
  onOpenRecord: (recordId: string) => void
}

function EvidenceLinks({ ids, records, onOpenRecord }: {
  ids: readonly string[]
  records: readonly FrontierRecord[]
  onOpenRecord: (recordId: string) => void
}) {
  const evidence = ids.flatMap((id) => {
    const record = records.find((item) => item.id === id)
    return record ? [record] : []
  })
  if (!evidence.length) return null
  return <ul className="frontier-brief-sources">{evidence.map((record) => (
    <li key={record.id}><span>{record.source_name}</span><button type="button" onClick={() => onOpenRecord(record.id)}>{record.title}</button></li>
  ))}</ul>
}

function EvidenceMatrix({ brief, records, onOpenRecord }: {
  brief: ResearchBrief
  records: readonly FrontierRecord[]
  onOpenRecord: (recordId: string) => void
}) {
  const { topic: { brief: copy } } = useFrontierCopy()
  const columns = [
    { id: 'development', label: copy.columns.development, statements: brief.development ? [brief.development] : [] },
    { id: 'consensus', label: copy.columns.consensus, statements: brief.consensus },
    { id: 'differences', label: copy.columns.differences, statements: brief.differences },
    { id: 'methods', label: copy.columns.methods, statements: brief.methods },
    { id: 'implication', label: copy.columns.implication, statements: brief.researchImplication ? [brief.researchImplication] : [] },
  ].filter((column) => column.statements.length)
  const papers = brief.evidenceRecordIds.flatMap((id) => {
    const record = records.find((item) => item.id === id)
    return record ? [record] : []
  }).slice(0, 5)
  if (!columns.length || !papers.length) return null
  return <figure className="frontier-evidence-map">
    <figcaption>{copy.caption}</figcaption>
    <table><thead><tr><th scope="col">{copy.related}</th>{columns.map((column) => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{papers.map((record) => <tr key={record.id}><th scope="row"><button type="button" onClick={() => onOpenRecord(record.id)}>{record.title}</button><small>{record.source_name}</small></th>{columns.map((column) => {
        const cited = column.statements.some((statement) => statement.evidenceRecordIds.includes(record.id))
        return <td key={column.id} aria-label={cited ? copy.cited : copy.notCited}>{cited ? <span className="frontier-evidence-dot" aria-hidden="true" /> : null}</td>
      })}</tr>)}</tbody>
    </table>
    <p>{copy.legend}</p>
  </figure>
}

export function FrontierResearchBrief({ topic, records, featured = false, expanded = false, onOpenTopic, onOpenRecord }: BriefProps) {
  const { page, topic: copy } = useFrontierCopy()
  const brief = topic.researchBrief
  const editorial = topic.editorialBrief
  if (!brief && !editorial) return null
  const headline = brief?.headline || editorial!.title
  const development = brief?.development?.text || editorial?.summary
  const implication = brief?.researchImplication?.text || editorial?.whyItMatters
  const ids = brief?.evidenceRecordIds || editorial?.evidenceRecordIds || []
  const availableIds = ids.filter((id) => records.some((record) => record.id === id))
  const sourceImage = featured ? availableIds.flatMap((id) => records.find((record) => record.id === id)?.media ?? [])[0] : undefined
  const Heading = featured || expanded ? 'h2' : 'h3'
  function statements(section: 'consensus' | 'differences' | 'methods', items: FrontierEvidenceStatement[] | undefined) {
    if (!items?.length) return null
    return <section className="frontier-brief-section"><h3>{copy[section]}</h3>{items.map((item, index) => (
      <div key={`${section}-${index}`}><p>{item.text}</p><EvidenceLinks ids={item.evidenceRecordIds} records={records} onOpenRecord={onOpenRecord} /></div>
    ))}</section>
  }
  return (
    <article className="frontier-brief" data-featured={featured} data-expanded={expanded} data-evidence-map={featured && Boolean(brief)} data-source-image={Boolean(sourceImage)}>
      <div className="frontier-section-meta"><span>{topic.title}</span><span>{topic.stream === 'practice' ? page.kinds.practice : copy.progress}</span><span>{copy.brief.count(availableIds.length)}</span></div>
      <Heading>{expanded ? headline : <button type="button" onClick={() => onOpenTopic(topic.id)}>{headline}</button>}</Heading>
      {development ? <p className="frontier-brief-development">{development}</p> : null}
      {implication ? <div className="frontier-brief-implication"><h3>{copy.brief.relevance}</h3><p>{implication}</p></div> : null}
      {sourceImage ? <FrontierSourceFigure media={sourceImage} /> : null}
      {featured && brief ? <EvidenceMatrix brief={brief} records={records} onOpenRecord={onOpenRecord} /> : null}
      {expanded ? <>
        {statements('consensus', brief?.consensus)}
        {statements('differences', brief?.differences)}
        {statements('methods', brief?.methods)}
        {brief?.priorityReads.length ? <section className="frontier-brief-section"><h3>{copy.brief.next}</h3><ol className="frontier-priority-reads">{brief.priorityReads.map((read) => {
          const record = records.find((item) => item.id === read.recordId)
          return record ? <li key={read.recordId}><button type="button" onClick={() => onOpenRecord(read.recordId)}>{record.title}</button><p>{read.reason}</p><small>{record.source_name}</small></li> : null
        })}</ol></section> : null}
        <details className="frontier-brief-evidence"><summary>{copy.brief.all(availableIds.length)}</summary><EvidenceLinks ids={availableIds} records={records} onOpenRecord={onOpenRecord} /></details>
      </> : <>
        {featured && brief ? null : <EvidenceLinks ids={availableIds.slice(0, featured ? 3 : 2)} records={records} onOpenRecord={onOpenRecord} />}
        <button className="frontier-topic-link" type="button" onClick={() => onOpenTopic(topic.id)}>{copy.brief.open} <ArrowRightIcon size={13} aria-hidden="true" /></button>
      </>}
    </article>
  )
}

export function FrontierTopicTimeline({ topic, sources = [], compact = false }: { topic: FrontierTopic; sources?: readonly { id: string; name: string }[]; compact?: boolean }) {
  const { topic: { chart } } = useFrontierCopy()
  const groups = new Map<string, FrontierIssue[]>()
  for (const issue of topic.issueSeries ?? []) {
    if (!issue.coverageComplete || issue.share === null || issue.denominator <= 0) continue
    groups.set(issue.comparisonGroup, [...(groups.get(issue.comparisonGroup) ?? []), issue])
  }
  const comparable = [...groups.values()].filter((issues) => issues.length >= 2).toSorted((a, b) => b.length - a.length)[0]?.toSorted((a, b) => a.publicationMonth.localeCompare(b.publicationMonth)).slice(-8)
  if (comparable) {
    const width = comparable.length * 24
    return <figure className="frontier-timeline frontier-issue-timeline">
      <svg viewBox={`0 0 ${width} 44`} role="img" aria-label={chart.issueLabel(topic.title)}>
        <title>{comparable.map((issue) => chart.issue(issue.label, issue.topicRecordCount, issue.denominator, Math.round(issue.share! * 100))).join(chart.separator)}</title>
        {comparable.map((issue, index) => <rect key={issue.issueId} x={index * 24 + 4} y={42 - issue.share! * 38} width={16} height={issue.share! * 38} rx={1} />)}
        <line x1={0} y1={43} x2={width} y2={43} />
      </svg>
      <figcaption>{compact ? <><span>{comparable[0].publicationMonth}—{comparable.at(-1)!.publicationMonth}</span><span>{chart.share}</span></> : <><span>{comparable[0].label}</span><span>{comparable.at(-1)!.label}</span></>}</figcaption>
      <small>{sources.find((source) => source.id === comparable[0].sourceId)?.name} · {chart.share} · {Math.round(comparable[0].share! * 100)}% → {Math.round(comparable.at(-1)!.share! * 100)}%</small>
    </figure>
  }
  const months = topic.monthlySeries?.slice(-12) ?? []
  if (!months.length || !months.some((month) => month.recordCount)) return null
  const max = Math.max(...months.map((month) => month.recordCount), 1)
  const width = months.length * 18
  return <figure className="frontier-timeline">
    <svg viewBox={`0 0 ${width} 44`} role="img" aria-label={chart.monthLabel(topic.title)}>
      <title>{months.map((month) => chart.month(month.month, month.isPartialMonth, month.recordCount)).join(chart.separator)}</title>
      {months.map((month, index) => <rect key={month.month} x={index * 18 + 2} y={42 - month.recordCount / max * 38} width={12} height={month.recordCount / max * 38} rx={1} />)}
      <line x1={0} y1={43} x2={width} y2={43} />
    </svg>
    <figcaption>{compact ? <><span>{months[0].month}—{months.at(-1)!.month}</span><span>{chart.monthCaption}</span></> : <><span>{months[0].month}</span><span>{months.at(-1)!.month}{months.at(-1)!.isPartialMonth ? ` · ${chart.partial}` : ""}</span></>}</figcaption>
  </figure>
}
