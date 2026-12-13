import { Link, useSearchParams } from 'react-router'
import { PlusIcon } from '@phosphor-icons/react'

import { MyResearchPage, RecentResearchPanel } from '../../modules/account'
import { PageContent, PageShell } from '../ui/PageShell'
import { RouterLinkAdapter } from '../ui/RouterLinkAdapter'
import { WorkbenchDestinations } from './WorkbenchDestinations'
import { getWorkbenchHomeCopy } from './workbenchHomeCopy'
import { useAppLocale } from '../../i18n/appLocale'
import { workbenchControls } from '../../ui/workbenchControls'
import './app-home.css'

export function AppHomePage() {
  const { locale } = useAppLocale()
  const { hero, research } = getWorkbenchHomeCopy(locale)
  const [searchParams] = useSearchParams()
  const showingAllResearch = searchParams.get('research') === 'all'

  return (
    <PageShell wide shader>
      <PageContent>
        <div className="work-home">
          <div className="work-home__canvas">
            <header className="work-home__hero">
              <div className="work-home__hero-copy">
                <h1>{hero.title}</h1>
                <p>{hero.subtitle}</p>
              </div>
              <Link className={`work-home__start ${workbenchControls.start}`} to="/research/new">
                <PlusIcon size={17} weight="regular" aria-hidden="true" />
                {hero.newResearch}
              </Link>
            </header>

            <div className="work-home__workspace">
              <WorkbenchDestinations />

              <section className="work-home__section work-home__section--recent" aria-labelledby="work-home-recent-title">
                <div className="work-home__section-heading">
                  <div>
                    <p>{research.inProgress}</p>
                    <h2 id="work-home-recent-title">
                      {showingAllResearch ? research.allHeading : research.recentHeading}
                    </h2>
                  </div>
                  <nav
                    className={`work-home__views ${workbenchControls.viewSwitch}`}
                    aria-label={research.viewLabel}
                    data-view={showingAllResearch ? 'all' : 'recent'}
                  >
                    {showingAllResearch
                      ? <Link to="/app">{research.recentTab}</Link>
                      : <span aria-current="page">{research.recentTab}</span>}
                    {showingAllResearch
                      ? <span aria-current="page">{research.allTab}</span>
                      : <Link to="/app?research=all">{research.allTab}</Link>}
                  </nav>
                </div>

                <div
                  className={showingAllResearch ? workbenchControls.allPane : workbenchControls.recentPane}
                  role={showingAllResearch ? undefined : 'region'}
                  aria-label={showingAllResearch ? undefined : research.recentRegion}
                >
                  {showingAllResearch
                    ? <MyResearchPage />
                    : <RecentResearchPanel LinkComponent={RouterLinkAdapter} />}
                </div>
              </section>
            </div>
          </div>
        </div>
      </PageContent>
    </PageShell>
  )
}
