import { useFrontierCopy } from './frontierCopy';
import { BrandLoading } from '../../ui/BrandLoading';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FrontierCalendarData } from './frontierReadingTypes';
import type { FrontierDataset } from './dataset';

export function FrontierReadingDate({ readingDate, maxReadingDate, onReadingDateChange }: {
  readingDate: string;
  maxReadingDate: string;
  onReadingDateChange?: (date: string) => void;
}) {
  const { reading } = useFrontierCopy();
  const shiftDate = (delta: number) => {
    const date = new Date(`${readingDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + delta);
    const next = date.toISOString().slice(0, 10);
    if (next <= maxReadingDate) onReadingDateChange?.(next);
  };
  const date = new Date(`${readingDate}T12:00:00Z`);
  return <header className="frontier-reading-date">
    <div><small>{reading.yearAndWeekday(date)}</small><h1>{reading.monthDay(date)}</h1></div>
    <div className="frontier-date-actions">
      <button type="button" aria-label={reading.previous} disabled={!onReadingDateChange} onClick={() => shiftDate(-1)}>‹</button>
      <label>
        <span className="knowledge-ui__visually-hidden">{reading.date}</span>
        <input aria-label={reading.date} type="date" value={readingDate} max={maxReadingDate}
          disabled={!onReadingDateChange} onChange={event => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value) && event.target.value <= maxReadingDate)
              onReadingDateChange?.(event.target.value);
          }} />
      </label>
      <button type="button" aria-label={reading.next} disabled={!onReadingDateChange || readingDate >= maxReadingDate} onClick={() => shiftDate(1)}>›</button>
    </div>
  </header>;
}

export function FrontierCalendar({ data, calendar, readingDate, onOpenRecord, loading, error, onRetry, onRequestRecords }: {
  data: FrontierDataset; calendar?: FrontierCalendarData | null; readingDate: string; onOpenRecord: (id: string) => void; loading?: boolean; error?: string; onRetry?: () => void; onRequestRecords?: (ids: string[]) => void;
}) {
  const { page, reading: { calendar: copy } } = useFrontierCopy();
  const [month, setMonth] = useState(readingDate.slice(0, 7));
  const [selected, setSelected] = useState('');
  useEffect(() => { setMonth(readingDate.slice(0, 7)); setSelected(''); }, [readingDate]);
  const counts = new Map((calendar?.days ?? []).map(day => [day.date, day]));
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(year, m - 1, 1)).getUTCDay() + 6) % 7;
  const iso = (day: number) => `${month}-${String(day).padStart(2, '0')}`;
  const heatViewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = heatViewport.current;
    if (!viewport) return;
    // Centre only this horizontal scroller, never the surrounding reader.
    // Picking a date or switching language must not reset a manual scroll.
    let lastWidth = -1;
    function revealCutoff() {
      if (!viewport || viewport.clientWidth === lastWidth) return;
      lastWidth = viewport.clientWidth;
      const day = viewport.querySelector<HTMLElement>('[data-cutoff]');
      if (!day || viewport.scrollWidth <= viewport.clientWidth) return;
      const bounds = day.getBoundingClientRect();
      viewport.scrollLeft += bounds.left - viewport.getBoundingClientRect().left
        + (bounds.width - viewport.clientWidth) / 2;
    }
    revealCutoff();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealCutoff);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [readingDate]);
  const heatYear = Number(readingDate.slice(0, 4));
  const heatStart = Date.UTC(heatYear, 0, 1);
  const heatDays = Math.round((Date.UTC(heatYear + 1, 0, 1) - heatStart) / 86400000);
  const moveMonth = (delta: number) => { setMonth(new Date(Date.UTC(year, m - 1 + delta, 1)).toISOString().slice(0, 7)); setSelected(''); };
  const openDay = (date: string) => { setMonth(date.slice(0, 7)); setSelected(date); onRequestRecords?.(counts.get(date)?.record_ids ?? []); };
  const evidence = (ids: string[]) => ids.flatMap(id => {
    const record = data.records.find(item => item.id === id);
    return record && record.verification_status !== 'review_queue'
      ? [record] : data.partialRecords && !record ? [{ id, title: page.viewRecord(id) }] : [];
  }).map(record => <button type="button" key={record.id} onClick={() => onOpenRecord(record.id)}>{record.title}</button>);
  const selectedRecords = selected ? evidence(counts.get(selected)?.record_ids ?? []) : [];
  const dayButton = (date: string, heat = false) => {
    const count = counts.get(date)?.count ?? 0;
    const heatDate = heat ? { 'data-day': date.slice(5), 'data-cutoff': date === readingDate || undefined } : {};
    if (heat && (!calendar || count === 0 || date > readingDate))
      return <span key={date} {...heatDate} data-level="0" title={copy.blank(date)} aria-hidden="true" />;
    return <button key={date} {...heatDate} type="button" aria-label={copy.day(date, count)} aria-pressed={selected === date}
      disabled={!calendar || loading || date > readingDate} data-level={count === 0 ? 0 : count < 3 ? 1 : count < 8 ? 2 : 3}
      title={copy.tooltip(date, count)} onClick={() => openDay(date)}>{heat ? null : Number(date.slice(8))}</button>;
  };
  return <aside className="frontier-calendar-rail" aria-label={copy.rail}>
    <section aria-labelledby="frontier-calendar-title">
      <header className="frontier-reading-section"><h2 id="frontier-calendar-title">{copy.title}</h2><span>{copy.published}</span></header>
      <div className="frontier-calendar-month">
        <button type="button" aria-label={copy.previous} disabled={year !== heatYear || m === 1} onClick={() => moveMonth(-1)}>‹</button>
        <strong>{copy.month(year, m)}</strong>
        <button type="button" aria-label={copy.next} disabled={month >= readingDate.slice(0, 7)} onClick={() => moveMonth(1)}>›</button>
      </div>
      {loading ? <BrandLoading compact message={copy.loading} />
        : error ? <p role="alert">{copy.error}{onRetry ? <button type="button" onClick={onRetry}>{page.retry}</button> : null}</p>
          : !calendar ? <p className="frontier-reading-status">{copy.empty}</p> : null}
      <div className="frontier-calendar-grid">
        <div className="frontier-calendar-week" aria-hidden="true">{copy.weekdays.map(day => <span key={day}>{day}</span>)}</div>
        <div className="frontier-calendar-days">
          {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} />)}
          {Array.from({ length: daysInMonth }, (_, i) => dayButton(iso(i + 1)))}
        </div>
      </div>
      {selected ? <section className="frontier-calendar-results" aria-label={copy.results(selected)}>
        <h3>{copy.results(selected)}</h3>
        {selectedRecords.length ? selectedRecords : <p>{copy.emptyDay}</p>}
      </section> : null}
    </section>
    <section aria-labelledby="frontier-heat-title">
      <header className="frontier-reading-section"><h2 id="frontier-heat-title">{copy.heatmap}</h2><span>{copy.year(heatYear)}</span></header>
      <div className="frontier-heat-months" aria-hidden="true">{copy.quarters.map(label => <span key={label}>{label}</span>)}</div>
      <p className="frontier-heat-hint">{copy.scroll}</p>
      <div ref={heatViewport} className="frontier-heat-scroll" role="group" aria-label={copy.weeks} tabIndex={0}>
        <div className="frontier-heatmap">
          {Array.from({ length: (new Date(heatStart).getUTCDay() + 6) % 7 }, (_, i) => <span key={`pad-${i}`} />)}
          {Array.from({ length: heatDays }, (_, i) => dayButton(new Date(heatStart + i * 86400000).toISOString().slice(0, 10), true))}
        </div>
      </div>
      <p className="frontier-reading-status">{copy.legend}</p>
    </section>
    {calendar ? <details className="frontier-calendar-precision">
      <summary>{copy.precision}</summary>
      <p>{copy.unassigned(
        calendar.month_precision.reduce((n, item) => n + item.count, 0),
        calendar.issue_precision.reduce((n, item) => n + item.count, 0),
      )}</p>
      {calendar.month_precision.map(item => <details key={item.month} onToggle={event => {
        if (event.currentTarget.open) onRequestRecords?.(item.record_ids);
      }}><summary>{item.month} · {page.count(item.count)}</summary>{evidence(item.record_ids)}</details>)}
      {calendar.issue_precision.map(item => <details key={item.issue_id} onToggle={event => {
        if (event.currentTarget.open) onRequestRecords?.(item.record_ids);
      }}>
        <summary>{data.sources.find(source => source.id === item.source_id)?.name || item.source_id} · {item.issue_id} · {page.count(item.count)}</summary>
        {evidence(item.record_ids)}
      </details>)}
      {calendar.undated_record_ids.length ? <p>{copy.undated(calendar.undated_record_ids.length)}</p> : null}
    </details> : null}
  </aside>;
}
