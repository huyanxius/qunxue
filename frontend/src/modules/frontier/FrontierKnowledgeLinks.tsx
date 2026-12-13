import { useFrontierCopy } from './frontierCopy';
import type { KnowledgeReadingLinks } from './readingInsightsApi';
import './frontier-reading-insights.css';

export function FrontierKnowledgeLinks({ links }: { links: KnowledgeReadingLinks }) {
  const { evidence: { links: copy } } = useFrontierCopy();
  const { release, state } = links;
  return <section className="frontier-reading-insights" aria-label={copy.title}>
    <h3>{copy.title}</h3>
    {state !== 'ready' && state !== 'low_evidence' && <p>{copy.empty[state]}</p>}
    {state === 'low_evidence' && <p>{copy.low}</p>}
    {release && <>
      <p>{copy.release}{release.id} · {release.level ? copy.level[release.level] : copy.unknown}</p>
      <ul>{links.matches.map(item => <li key={item.id}>
        <a href={`/knowledge/${encodeURIComponent(item.id)}?${new URLSearchParams({ knowledge_release_id: release.id })}`}>{item.title}</a>
        <span>{copy.version} {item.version}</span><small>{copy.topics}{item.topics.join('、')}</small>
      </li>)}</ul>
    </>}
    {links.limitations.map(note => <p className="frontier-reading-note" key={note}>{note}</p>)}
  </section>;
}
