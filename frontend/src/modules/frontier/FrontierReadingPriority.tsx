import { useFrontierCopy } from './frontierCopy';
import type { ReadingPriority } from './readingInsightsApi';
import './frontier-reading-insights.css';

// Codes outside the known vocabulary can include a verbatim explanation from
// the reviewer. Do not translate that text or silently discard a new code.
function label(labels: Record<string, string>, key: string) {
  return Object.hasOwn(labels, key) ? labels[key] : key;
}

export function FrontierReadingPriority({ priority }: { priority: ReadingPriority }) {
  const { evidence: { priority: copy } } = useFrontierCopy();
  const { academic } = priority;
  const assessment = academic.status === 'assessed'
    ? (academic.value == null ? copy.noScore : copy.assessed(academic.value))
    : academic.status === 'partial' ? copy.partial : copy.unassessed;
  return <section className="frontier-reading-insights" aria-label={copy.region}>
    <h3>{copy.title}</h3>
    <p>{copy.level[priority.readinessLevel]} · {copy.version} {priority.recordVersion}</p>
    <p>{assessment}</p>
    <p className="frontier-reading-note">{copy.basis}</p>
    {priority.supportedFields.length > 0 && <p>{copy.support}{priority.supportedFields.map(field => label(copy.fields, field)).join('、')}</p>}
    {priority.sourceEvidence.map((item, index) => <div className="frontier-reading-source" key={`${item.blockId}-${index}`}>
      <p>{item.basisType === 'assistant_abstract_reading' ? copy.abstractSource : item.snippet ? copy.excerpt : copy.locator}</p>
      {item.snippet && <p>{item.snippet}</p>}<a href={item.url} target="_blank" rel="noreferrer">{item.locator} · {copy.open}</a>
    </div>)}
    <details><summary>{copy.missing}</summary>
      <dl>{priority.missingFields.map(({ field, reason }) => <div key={field}>
        <dt>{label(copy.fields, field)}</dt>
        <dd>{label(copy.reasons, reason)}</dd>
      </div>)}</dl>
      <p>{copy.rule}</p>
      <dl>{academic.criteria.map(item => <div key={item.key}>
        <dt>{label(copy.criteria, item.key)} · {copy.weight} {item.weight}%</dt>
        <dd>{item.score == null ? label(copy.reasons, item.missingReason ?? 'unassessed') : `${item.score}/4`}
          {item.rationale && <p>{item.rationale}</p>}
          {item.evidence.map((e, index) => <p key={index}>{e.locator} · {copy.version} {e.version} · {copy.reviewer} {e.reviewer}</p>)}
        </dd>
      </div>)}</dl>
      <small>{copy.ruleVersion(academic.ruleVersion)}</small>
    </details>
  </section>;
}
