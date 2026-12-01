import { Link } from 'react-router'

import knowledgeLibraryHero from '../../assets/workbench/knowledge-library-hero.webp'
import researchAgentHero from '../../assets/workbench/research-agent-hero.webp'
import { useAppLocale } from '../../i18n/appLocale'
import { getWorkbenchHomeCopy } from './workbenchHomeCopy'

export function WorkbenchDestinations() {
  const { locale } = useAppLocale()
  const { destinations: copy } = getWorkbenchHomeCopy(locale)
  const destinations = [
    {
      to: '/knowledge',
      title: copy.knowledge.title,
      description: copy.knowledge.description,
      image: knowledgeLibraryHero,
    },
    {
      to: '/agent',
      title: copy.agent.title,
      description: copy.agent.description,
      image: researchAgentHero,
    },
  ]
  return (
    <section className="workbench-destinations" aria-labelledby="workbench-destinations-title">
      <div className="work-home__section-heading">
        <div>
          <p>{copy.label}</p>
          <h2 id="workbench-destinations-title">{copy.title}</h2>
        </div>
      </div>
      <nav aria-label={copy.navigationLabel}>
        <div className="workbench-destinations__list">
          {destinations.map((destination) => (
            <Link className="workbench-destination" key={destination.to} to={destination.to}>
              <img
                className="workbench-destination__image"
                src={destination.image}
                alt=""
                aria-hidden="true"
              />
              <span className="workbench-destination__shade" aria-hidden="true" />
              <span className="workbench-destination__copy">
                <strong>{destination.title}</strong>
                <small>{destination.description}</small>
              </span>
              <span className="workbench-destination__arrow" aria-hidden="true">↗</span>
            </Link>
          ))}
        </div>
      </nav>
    </section>
  )
}
