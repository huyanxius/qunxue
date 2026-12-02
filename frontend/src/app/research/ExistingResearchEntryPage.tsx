import {
  ArrowRightIcon,
  CircleNotchIcon,
  FileTextIcon,
  FolderOpenIcon,
  XIcon,
} from '@phosphor-icons/react'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'

import { useAppLocale } from '../../i18n/appLocale'
import {
  continueInitialResearchMaterials,
  isSupportedResearchMaterialFile,
  prepareInitialResearchMaterialSelections,
  RESEARCH_MATERIAL_ACCEPT,
  type InitialResearchMaterialSelection,
} from '../../modules/research-materials'
import { createExistingResearchProject } from '../../modules/socio-match-workspace'
import { researchWorkspaceDestination } from '../research-workspace/researchProjectWorkspaceModel'
import { PageContent, PageShell } from '../ui/PageShell'
import { existingResearchStages, getExistingResearchEntryCopy } from './existingResearchEntryCopy'
import './existing-research-entry.css'

type ProjectStage = (typeof existingResearchStages)[number]
type EntryError =
  | { kind: 'unsupported'; filename: string }
  | { kind: 'provided'; message: string }
  | { kind: 'unknown' }

function entryRequestKey() {
  return globalThis.crypto?.randomUUID?.()
    ? `existing:${globalThis.crypto.randomUUID()}`
    : `existing:${Date.now()}`
}

export function ExistingResearchEntryPage() {
  const copy = getExistingResearchEntryCopy(useAppLocale().locale)
  const navigate = useNavigate()
  const requestKey = useRef<string | null>(null)
  const [projectTitle, setProjectTitle] = useState('')
  const [projectStage, setProjectStage] = useState<ProjectStage>(existingResearchStages[0])
  const [methodOrientation, setMethodOrientation] = useState('')
  const [files, setFiles] = useState<InitialResearchMaterialSelection[]>([])
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null)
  const acknowledgedUploads = useRef<{ taskId: string; keys: Set<string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<EntryError | null>(null)
  const errorMessage = error?.kind === 'unsupported' ? copy.unsupported(error.filename)
    : error?.kind === 'provided' ? error.message
      : error?.kind === 'unknown' ? copy.unknownError : null

  async function establishProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !projectTitle.trim() || files.length === 0) return
    const unsupported = files.find(({ file }) => !isSupportedResearchMaterialFile(file))
    if (unsupported) {
      setError({ kind: 'unsupported', filename: unsupported.file.name })
      return
    }

    setBusy(true)
    setError(null)
    try {
      requestKey.current ??= entryRequestKey()
      const taskId = createdTaskId ?? (await createExistingResearchProject(requestKey.current, {
        projectTitle: projectTitle.trim(),
        projectStage,
        methodOrientation: methodOrientation.trim() || undefined,
      })).taskId
      setCreatedTaskId(taskId)
      if (acknowledgedUploads.current?.taskId !== taskId) {
        acknowledgedUploads.current = { taskId, keys: new Set() }
      }
      await continueInitialResearchMaterials(taskId, files, acknowledgedUploads.current.keys)
      navigate(researchWorkspaceDestination(taskId, 'materials'), { replace: true })
    } catch (cause: unknown) {
      setError(cause instanceof Error ? { kind: 'provided', message: cause.message } : { kind: 'unknown' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <PageShell>
      <PageContent>
        <main className="research-entry" aria-labelledby="research-entry-title">
          <header className="research-entry__heading">
            <Link to="/research/new">{copy.back}</Link>
            <span><FolderOpenIcon size={15} />{copy.badge}</span>
            <h1 id="research-entry-title">{copy.heading}</h1>
            <p>{copy.intro}</p>
          </header>

          <div className="research-entry__layout">
            <form className="research-entry__form" noValidate onSubmit={establishProject}>
              <label htmlFor="research-project-title">
                <span>{copy.title}</span>
                <input
                  id="research-project-title"
                  autoFocus
                  required
                  maxLength={300}
                  value={projectTitle}
                  onChange={(event) => setProjectTitle(event.target.value)}
                  placeholder={copy.titlePlaceholder}
                />
              </label>

              <div className="research-entry__form-row">
                <label htmlFor="research-project-stage">
                  <span>{copy.stage}</span>
                  <select
                    id="research-project-stage"
                    value={projectStage}
                    onChange={(event) => setProjectStage(event.target.value as ProjectStage)}
                  >
                    {existingResearchStages.map((stage) => <option key={stage} value={stage}>{copy.stages[stage]}</option>)}
                  </select>
                </label>
                <label htmlFor="research-method-orientation">
                  <span>{copy.method} <small aria-hidden="true">{copy.optional}</small></span>
                  <input
                    id="research-method-orientation"
                    maxLength={300}
                    value={methodOrientation}
                    onChange={(event) => setMethodOrientation(event.target.value)}
                    placeholder={copy.methodPlaceholder}
                  />
                </label>
              </div>

              <label className="research-entry__drop" htmlFor="research-initial-materials">
                <FileTextIcon size={23} />
                <strong>{copy.choose}</strong>
                <span>{copy.hint}</span>
                <input
                  id="research-initial-materials"
                  aria-label={copy.choose}
                  type="file"
                  multiple
                  required
                  accept={RESEARCH_MATERIAL_ACCEPT}
                  onChange={(event) => {
                    setFiles(prepareInitialResearchMaterialSelections(Array.from(event.target.files ?? [])))
                    setError(null)
                  }}
                />
              </label>

              {errorMessage ? <p className="research-entry__error" role="alert">{errorMessage}</p> : null}
              <button className="research-entry__submit" type="submit" disabled={busy || !projectTitle.trim() || files.length === 0}>
                {busy ? <><CircleNotchIcon size={16} />{copy.busy}</> : <>{copy.submit} <ArrowRightIcon size={16} /></>}
              </button>
            </form>

            <aside className="research-entry__manifest" aria-label={copy.manifestName}>
              <header><span>{copy.manifestTitle}</span><strong>{files.length ? copy.count(files.length) : copy.empty}</strong></header>
              {files.length ? (
                <ol>
                  {files.map(({ file, requestKey }) => (
                    <li key={requestKey}>
                      <FileTextIcon size={15} />
                      <span><strong>{file.name}</strong><small>{Math.max(1, Math.ceil(file.size / 1024))} KB</small></span>
                      <button type="button" aria-label={copy.remove(file.name)} onClick={() => setFiles((current) => current.filter((entry) => entry.requestKey !== requestKey))}><XIcon size={13} /></button>
                    </li>
                  ))}
                </ol>
              ) : <p>{copy.instructions}</p>}
              <footer>{copy.footer}</footer>
            </aside>
          </div>
        </main>
      </PageContent>
    </PageShell>
  )
}
