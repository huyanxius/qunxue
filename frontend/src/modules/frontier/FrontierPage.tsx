import { useFrontierCopy } from './frontierCopy';
import { BrandLoading } from '../../ui/BrandLoading';
import "../../styles/selection-controls.css";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  MagnifyingGlassIcon,
} from "@phosphor-icons/react";
import {
  filterFrontier,
  sourceDate,
  type FrontierRecord,
  type FrontierState,
} from "./model";
import { FrontierCorpusOverview } from "./FrontierCorpusOverview";
import { hasCompleteCorpusOverview } from "./corpusOverview";
import { FrontierSourceFigure } from "./FrontierSourceFigure";
import { FrontierTopicPanel, FrontierTopicRows, FrontierRecordResults, type FrontierPagination } from "./FrontierTopicPanel";
import type { FrontierDataset } from "./dataset";
import "../../styles/knowledge-library.css";
import "./frontier.css";
import "./frontier-reading.css";
import { FrontierFocus, FrontierTrends } from "./FrontierReadingHome";
import { FrontierCalendar, FrontierReadingDate } from "./FrontierCalendar";
import type { FrontierCalendarData, FrontierPeriodData } from "./frontierReadingTypes";

// Keep list positions across route unmounts while this browser session is open.
const liveScrollPositions = new Map<string, number>();

export interface FrontierPageProps {
  data: FrontierDataset;
  state: FrontierState;
  onStateChange: (state: FrontierState) => void;
  onOpenLibrary: () => void;
  readingDate?: string;
  maxReadingDate?: string;
  onReadingDateChange?: (date: string) => void;
  calendar?: FrontierCalendarData | null;
  report?: FrontierPeriodData | null;
  reportTopic?: string;
  onReportTopicChange?: (key: string) => void;
  comparisonYear?: number | null;
  onComparisonYearChange?: (year: number | null) => void;
  loading?: boolean;
  calendarLoading?: boolean;
  reportLoading?: boolean;
  calendarError?: string;
  reportError?: string;
  dataError?: string;
  onRetry?: () => void;
  renderRecordInsights?: (id: string) => ReactNode;
  onRequestRecords?: (ids: string[]) => void;
  pagination?: FrontierPagination;
  listRecords?: readonly FrontierRecord[];
  focusRecords?: readonly FrontierRecord[];
  selectedRecord?: FrontierRecord | null;
  detailLoading?: boolean;
  detailError?: boolean;
  onRetryDetail?: () => void;
  topicLoading?: boolean;
  topicError?: boolean;
  onRetryTopic?: () => void;
  statisticsError?: boolean;
  metadataError?: boolean;
  onRetryMetadata?: () => void;

}
function landingRecords(records: FrontierRecord[], landing: FrontierState['landingView'], kind: FrontierState['kind']) {
  return (landing ?? 'overview') === 'overview' && kind === 'all' ? records.filter(record => ['lead_only', 'verified_frontier'].includes(record.verification_status)) : records;
}
const kinds = ['all', 'research', 'practice'] as const;
const views = ['overview', 'topics', 'papers'] as const;

function SourceLink({ record }: { record: FrontierRecord }) {
  const { evidence } = useFrontierCopy();
  return (
    <a
      className="frontier-source-link"
      href={record.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {evidence.source} <ArrowUpRightIcon size={14} aria-hidden="true" />
    </a>
  );
}
function RecordDetail({
  record,
  onBack,
}: {
  record: FrontierRecord;
  onBack: () => void;
}) {
  const { evidence, page } = useFrontierCopy();
  const methods = Array.isArray(record.methods)
    ? record.methods.join("、")
    : record.methods;
  return (
    <article
      className="frontier-detail"
      aria-labelledby="frontier-detail-title"
    >
      <button className="knowledge-library__results-back" type="button" onClick={onBack}>
        <ArrowLeftIcon size={16} />
        {page.backToList}
      </button>
      <div className="frontier-meta">
        <span>{record.source_name}</span>
        <span>{record.published_at_display}</span>
      </div>
      <h1 id="frontier-detail-title">{record.title}</h1>
      <p className="frontier-byline">
        {record.authors?.join("、") || record.source_publisher}
      </p>
      {record.summary.trim() ? <section className="frontier-abstract" aria-labelledby="frontier-abstract-title">
        <h2 id="frontier-abstract-title">{evidence.abstract}</h2>
        <p className="frontier-detail__summary">{record.summary}</p>
      </section> : null}
      <div className="frontier-detail__source">
        <div>
          <strong>{record.source_publisher}</strong>
          <small>{sourceDate(record, evidence.date)}</small>
        </div>
        <SourceLink record={record} />
      </div>
      {record.media?.slice(0, 2).map((media) => <FrontierSourceFigure key={media.url} media={media} />)}
      {record.why_read ? <section><h2>{evidence.why}</h2><p>{record.why_read}</p></section> : null}
      {record.research_question ? (
        <section>
          <h2>{evidence.question}</h2>
          <p>{record.research_question}</p>
        </section>
      ) : null}
      {record.findings.some((finding) => finding.trim()) ? <section>
        <h2>
          {record.verification_status === "practice_signal"
            ? evidence.practice
            : evidence.findings}
        </h2>
        {record.findings.map((finding) => (
          <p key={finding}>{finding}</p>
        ))}
      </section> : null}
      {methods || record.data ? (
        <section>
          <h2>{evidence.methods}</h2>
          {methods ? <p>{methods}</p> : null}
          {record.data ? <p>{record.data}</p> : null}
        </section>
      ) : null}
      <details className="frontier-detail__evidence">
        <summary>{evidence.info}</summary>
        <p>{record.source_publisher} · {record.published_at_display}</p>
        <p>{record.verification_status === "practice_signal" ? evidence.practiceBasis
          : record.verification_status === "lead_only" ? evidence.abstractBasis
            : record.verification_status === "verified_frontier" ? evidence.originalBasis : evidence.unknownBasis}</p>
        {record.source_published_at && record.source_published_at !== record.published_at ? <p>{evidence.updated} {record.source_published_at}</p> : null}
        <SourceLink record={record} />
      </details>

    </article>
  );
}

export function FrontierPage({ state, onStateChange, data, readingDate = data.asOf, maxReadingDate = data.asOf, onReadingDateChange, calendar, report, reportTopic, onReportTopicChange, comparisonYear, onComparisonYearChange, loading, calendarLoading, reportLoading, calendarError, reportError, dataError, onRetry, renderRecordInsights, onRequestRecords, pagination, listRecords, focusRecords, selectedRecord, detailLoading, detailError, onRetryDetail, topicLoading, topicError, onRetryTopic, statisticsError, metadataError, onRetryMetadata }: FrontierPageProps) {
  const { page } = useFrontierCopy();
  const [input, setInput] = useState(state.query);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(data.partialRecords ? liveScrollPositions : new Map<string, number>());
  const listKey = [readingDate, state.query, state.kind, state.source, state.topic, state.landingView, state.topicView].join("|");
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = state.record ? 0 : (scrollPositions.current.get(listKey) ?? 0);
  }, [listKey, state.record, loading, pagination?.loading, data.records.length]);
  useLayoutEffect(() => setInput(state.query), [state.query]);
  const allRecords = data.records;
  const allSources = pagination ? data.sources.map(source => ({ value: source.id, label: source.name })) : [...new Set(allRecords.map(record => record.source_name))].map(name => ({ value: name, label: name }));
  const topic = data.topics.find((item) => item.id === state.topic);
  const eligible = topic ? allRecords.filter((record) => topic.recordIds.includes(record.id)) : allRecords;
  const records = pagination ? [...(listRecords ?? allRecords)] : filterFrontier(eligible, topic ? { ...state, topic: "" } : state);
  const homeRecords = landingRecords(records, state.landingView, state.kind);
  const corpusReady = hasCompleteCorpusOverview(data);
  const landing = state.landingView ?? "overview";
  const selected = pagination ? selectedRecord : allRecords.find((record) => record.id === state.record);
  const changeFilter = (patch: Partial<FrontierState>) => onStateChange({ ...state, ...patch, record: "", limit: 6 });
  const topics = data.topics.filter((item) => item.counts.total > 0 && item.key !== "uncategorized" && (state.kind === "all" || item.stream === state.kind)).toSorted((a, b) => Number(Boolean(b.researchBrief || b.editorialBrief)) - Number(Boolean(a.researchBrief || a.editorialBrief)) || b.counts.total - a.counts.total);
  const hasFilters = Boolean(state.query || state.source || state.kind !== "all");
  const openRecord = (record: string) => onStateChange({ ...state, record });
  return <section className="knowledge-surface knowledge-library frontier frontier-feedly" data-dimension-tone="ontology">
    <main className="knowledge-library__main">
      <header className="knowledge-library__topbar"><p><span>{page.library}</span><b>/</b>{page.title}</p>
        <form className="knowledge-library__search frontier-search" role="search" aria-label={page.search} onSubmit={(event) => { event.preventDefault(); changeFilter({ query: input, topicView: "sources", landingView: "papers" }); }}>
          <MagnifyingGlassIcon size={15} aria-hidden="true" /><label htmlFor="frontier-search-input" className="knowledge-ui__visually-hidden">{page.query}</label><input id="frontier-search-input" type="search" value={input} onChange={(event) => setInput(event.target.value)} placeholder={page.placeholder} maxLength={200} /><button type="submit" aria-label={page.submit}><ArrowRightIcon size={14} aria-hidden="true" /></button>
        </form>
      </header>
      <div className="knowledge-library__content frontier-scroll" ref={scrollRef} data-topic-open={Boolean(topic && !state.record)} onScroll={(event) => { if (!state.record && !loading && !pagination?.loading) { scrollPositions.current.set(listKey, event.currentTarget.scrollTop); if (scrollPositions.current.size > 100) scrollPositions.current.delete(scrollPositions.current.keys().next().value!); } }}>
        <FrontierReadingDate readingDate={readingDate} maxReadingDate={maxReadingDate} onReadingDateChange={onReadingDateChange} />
        <div className="frontier-reading-layout"><div className="frontier-reading-primary">
        {loading ? <BrandLoading message={page.loadingDate} /> : dataError ? <div className="frontier-reading-status" role="alert"><p>{page.dateError}</p><button type="button" onClick={onRetry}>{page.reload}</button></div> : state.record && detailLoading ? <BrandLoading message={page.loadingRecord} /> : state.record && detailError ? <div role="alert"><p>{page.recordError}</p><button type="button" onClick={onRetryDetail}>{page.retry}</button><button type="button" onClick={() => onStateChange({ ...state, record: "" })}>{page.backToList}</button></div> : selected ? <><RecordDetail record={selected} onBack={() => onStateChange({ ...state, record: "" })} />{renderRecordInsights?.(selected.id)}</> : state.record ? <div className="frontier-empty"><h1>{page.notFound}</h1><button type="button" onClick={() => onStateChange({ ...state, record: "" })}>{page.backToList}</button></div> : <div className="frontier-workspace" data-topic-open={Boolean(topic)}>
          <div className="frontier-index">
            <p className="frontier-reading-scope">{data.corpusOverview
              ? page.totals(data.corpusOverview.statistics.researchCount, data.corpusOverview.statistics.practiceCount)
              : pagination
                ? statisticsError
                  ? <>{page.noStatistics}<button type="button" onClick={onRetry}>{page.retryStatistics}</button></>
                  : page.loadingStatistics
                : page.totals(
                    allRecords.filter(record => ["lead_only", "verified_frontier"].includes(record.verification_status)).length,
                    allRecords.filter(record => record.verification_status === "practice_signal").length,
                  )}</p>
            {!topic ? <div className="frontier-home-controls qx-selection-control" role="group" aria-label={page.views}>
              {views.map((id) => <button key={id} type="button" aria-pressed={landing === id} onClick={() => onStateChange({
                ...state, landingView: id, topic: "", record: "", kind: id === "overview" ? "all" : state.kind, limit: 6,
              })}>{page.landing[id]}</button>)}
            </div> : null}
            {!topic && landing === "overview" ? <><FrontierFocus records={focusRecords ?? records} onOpenRecord={openRecord} /><FrontierTrends data={data} report={report} topic={reportTopic} onTopicChange={onReportTopicChange} comparisonYear={comparisonYear} onComparisonYearChange={onComparisonYearChange} loading={reportLoading} error={reportError} onRetry={onRetry} onOpenRecord={openRecord} />{corpusReady ? <details className="frontier-long-review" onToggle={event => { if (event.currentTarget.open) onRequestRecords?.(data.corpusOverview?.overview?.sections.flatMap(section => section.statements.flatMap(statement => statement.evidenceRecordIds)) ?? []); }}><summary>{page.fullOverview}</summary><FrontierCorpusOverview data={data} onOpenRecord={openRecord} onRequestRecords={onRequestRecords} /></details> : null}</> : null}
            {topic || landing !== "overview" || !corpusReady ? <div className="frontier-filterbar"><div className="frontier-kind-controls qx-selection-control" aria-label={page.type}>{kinds.map((kind) => (
                <button type="button" key={kind} aria-label={page.kinds[kind]} aria-pressed={state.kind === kind}
                  onClick={() => changeFilter({ kind, topic: "", topicView: "overview" })}>{page.kinds[kind]}</button>
              ))}</div>
              {!topic ? <div className="frontier-selects"><select aria-label={page.pickTopic} value={state.topic} onChange={(event) => changeFilter({ topic: event.target.value, topicView: "overview" })}><option value="">{page.allTopics}</option>{topics.map((item) => <option key={item.id} value={item.id}>{item.title}{state.kind === "all" ? ` · ${page.stream[item.stream]}` : ""}</option>)}</select><select aria-label={page.pickSource} value={pagination ? data.sources.find(source => source.id === state.source || source.name === state.source)?.id || state.source : state.source} onChange={(event) => changeFilter({ source: event.target.value, topicView: "sources" })}><option value="">{page.allSources}</option>{allSources.map(source => <option key={source.value} value={source.value}>{source.label}</option>)}</select></div> : null}
            </div> : null}
            {(topic || landing === "topics") && topics.length ? <section className="frontier-topic-overview"><header><h2>{page.landing.topics}</h2><span>{page.topicCount(topics.length)}</span></header><FrontierTopicRows topics={topics} data={data} selected={state.topic} onSelect={(id) => changeFilter({ topic: id, topicView: "overview" })} /></section> : null}
            {!topic && (landing === "overview" || landing === "papers" || !corpusReady) ? <>
              {hasFilters ? <div className="knowledge-library__filters frontier-active-filter"><span>{[state.query, data.sources.find(source => source.id === state.source)?.name || state.source, state.kind !== "all" ? page.kinds[state.kind] : ""].filter(Boolean).join(" · ")}</span><button type="button" onClick={() => changeFilter({ query: "", source: "", kind: "all" })}>{page.clear}</button></div> : null}
              <div aria-live="polite" className="knowledge-ui__visually-hidden">{page.found(pagination?.total ?? records.length)}</div>
              <FrontierRecordResults records={homeRecords} state={state} title={hasFilters ? page.results : landing === "overview" ? page.latestResearch : page.recent} pagination={pagination} onStateChange={onStateChange} onOpenRecord={openRecord} />
            </> : null}
            {!topic && landing === "overview" && state.kind === "all" && allRecords.some(record => record.verification_status === "practice_signal") ? <section className="frontier-practice-reading" aria-label={page.news}><header className="frontier-reading-section"><h2>{page.news}</h2><span>{page.count(data.corpusOverview?.statistics.practiceCount ?? allRecords.filter(record => record.verification_status === "practice_signal").length)}</span></header><ul>{allRecords.filter(record => record.verification_status === "practice_signal").slice(0, 3).map(record => <li key={record.id}><small>{record.source_name} · {record.published_at_display}</small><button type="button" onClick={() => openRecord(record.id)}>{record.title}</button></li>)}</ul><button type="button" onClick={() => changeFilter({ kind: "practice", landingView: "papers" })}>{page.moreNews}</button></section> : null}
            {metadataError ? <p role="alert">{page.metadataError}<button type="button" onClick={onRetryMetadata}>{page.retryFilters}</button></p> : null}
          </div>
          {state.topic && topicLoading ? <BrandLoading message={page.loadingTopic} /> : state.topic && topicError ? <div role="alert"><p>{page.topicError}</p><button type="button" onClick={onRetryTopic}>{page.retryTopic}</button></div> : topic ? <FrontierTopicPanel topic={topic} data={data} records={records} state={state} onStateChange={onStateChange} onOpenRecord={openRecord} onClose={() => changeFilter({ topic: "", topicView: "overview" })} pagination={pagination} /> : null}
        </div>}
        </div><FrontierCalendar onRequestRecords={onRequestRecords} data={data} calendar={calendar} readingDate={readingDate} onOpenRecord={openRecord} loading={calendarLoading || loading} error={calendarError} onRetry={onRetry} /></div>
      </div>
    </main>
  </section>;
}
