import { ToolboxIcon } from '@phosphor-icons/react'
import { Link } from 'react-router'

import qualitativeCodingImage from '../../assets/research-tools/qualitative-coding.webp'
import dataCleaningImage from '../../assets/research-tools/data-cleaning.webp'
import surveyAnalysisImage from '../../assets/research-tools/survey-analysis.webp'
import interviewNotesImage from '../../assets/research-tools/interview-notes.webp'
import { useAppLocale } from '../../i18n/appLocale'
import { PageContent, PageShell } from '../ui/PageShell'
import '../home/app-home.css'
import { getResearchToolsCopy, type ResearchToolId } from './researchToolsCopy'
import { ResearchToolsShader } from './ResearchToolsShader'
import './research-tools.css'

type ResearchTool = {
  id: ResearchToolId
  image: string
  href?: string
  disabled?: boolean
}

const tools: readonly ResearchTool[] = [
  {
    id: 'qualitativeCoding',
    image: qualitativeCodingImage,
    href: '/research/materials?entry=batch-coding',
  },
  {
    id: 'dataCleaning',
    image: dataCleaningImage,
  },
  {
    id: 'surveyAnalysis',
    image: surveyAnalysisImage,
    disabled: true,
  },
  {
    id: 'interviewNotes',
    image: interviewNotesImage,
    href: '/research/materials?view=interviews',
  },
]

export function ResearchToolsPage() {
  const { locale } = useAppLocale()
  const copy = getResearchToolsCopy(locale)

  return (
    <PageShell workspace>
      <PageContent>
        <section className="research-tools-page" aria-label={copy.region} role="region">
          <ResearchToolsShader />
          <header className="research-tools-page__identity">
            <ToolboxIcon size={18} weight="regular" aria-hidden="true" />
            <h1>{copy.title}</h1>
          </header>

          <div className="research-tools-page__grid">
            {tools.map(({ id, image, disabled, href }) => {
              const { title, description } = copy.cards[id]
              return (
                <article
                  className={`workbench-destination research-tools-page__card${disabled ? ' is-disabled' : ''}`}
                  key={id}
                  aria-disabled={disabled || undefined}
                >
                  {href ? (
                    <Link className="research-tools-page__card-link" to={href} aria-label={copy.open(title)}>
                      <img className="workbench-destination__image" src={image} alt="" aria-hidden="true" />
                      <span className="workbench-destination__shade" aria-hidden="true" />
                      <span className="workbench-destination__copy">
                        <h2>{title}</h2>
                        <small>{description}</small>
                      </span>
                      <span className="workbench-destination__arrow" aria-hidden="true">↗</span>
                    </Link>
                  ) : (
                    <>
                      <img className="workbench-destination__image" src={image} alt="" aria-hidden="true" />
                      <span className="workbench-destination__shade" aria-hidden="true" />
                      <span className="workbench-destination__copy">
                        <h2>{title}</h2>
                        <small>{description}</small>
                      </span>
                      <span className="workbench-destination__arrow" aria-hidden="true">↗</span>
                    </>
                  )}
                </article>
              )
            })}
          </div>
        </section>
      </PageContent>
    </PageShell>
  )
}
