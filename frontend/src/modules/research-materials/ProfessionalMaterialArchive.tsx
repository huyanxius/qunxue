import {
  ArrowDownIcon,
  BookOpenTextIcon,
  CheckCircleIcon,
  FileArrowUpIcon,
  FolderPlusIcon,
  LinkSimpleIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import {
  formatArchiveNotice,
  getProfessionalArchiveCopy,
  type ArchiveNotice,
  type ProfessionalArchiveCopy,
} from './professionalArchiveCopy'
import {
  createLiteratureEntry,
  createMaterialBatch,
  createMaterialCollection,
  createMaterialRelation,
  createResearchCase,
  exportLiteratureEntries,
  getProfessionalMaterialArchive,
  importLiteratureEntries,
  ProfessionalMaterialsApiError,
  resolveDoiMetadata,
  updateProfessionalMaterialProfile,
  uploadMaterialBatch,
} from './professionalMaterialsApi'
import {
  CONSENT_SCOPES,
  DEIDENTIFICATION_STATUSES,
  MODEL_PROCESSING_SCOPES,
  profileUpdateFrom,
  RESEARCH_ROLES,
  RESEARCH_STAGES,
  SENSITIVITY_LEVELS,
  type LiteratureFormat,
  type MaterialKind,
  type MaterialRelationType,
  type ProfessionalMaterialArchive,
  type ProfessionalMaterialProfileUpdate,
} from './professionalMaterialsModel'
import type { ResearchMaterial } from './researchMaterialsModel'
import './professional-archive-layout.css'

type ProfessionalMaterialArchiveProps = {
  readonly taskId: string
  readonly selectedMaterial: ResearchMaterial
  readonly materials: readonly ResearchMaterial[]
  readonly onMaterialsChanged: () => void
}

const MATERIAL_RELATION_TYPES: readonly MaterialRelationType[] = [
  'derived_from', 'supplements', 'translation_of', 'version_of', 'describes', 'related',
]

const BATCH_KINDS: readonly MaterialKind[] = [
  'paper', 'interview_transcript', 'observation_record', 'field_note', 'other',
]

type ArchiveError = { cause: unknown; when: 'loading' | 'action' }

function failureText(error: ArchiveError, copy: ProfessionalArchiveCopy) {
  const { cause } = error
  if (cause instanceof ProfessionalMaterialsApiError && cause.fallbackKey) {
    return copy.failures[cause.fallbackKey]
  }
  if (cause instanceof Error) return cause.message
  return error.when === 'loading' ? copy.failures.load : copy.operationFailed
}

function parseAttributes(value: string): Record<string, string> {
  return Object.fromEntries(value.split(/[；;\n]/).map((part) => part.trim()).filter(Boolean)
    .map((part) => {
      const [key, ...rest] = part.split(/[=：:]/)
      return [key.trim(), rest.join('=').trim()]
    }).filter(([key, content]) => key && content))
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export function ProfessionalMaterialArchivePanel({
  taskId,
  selectedMaterial,
  materials,
  onMaterialsChanged,
}: ProfessionalMaterialArchiveProps) {
  const { locale } = useAppLocale()
  const copy = getProfessionalArchiveCopy(locale)
  const [archive, setArchive] = useState<ProfessionalMaterialArchive | null>(null)
  const [draft, setDraft] = useState<ProfessionalMaterialProfileUpdate | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ArchiveError | null>(null)
  const [notice, setNotice] = useState<ArchiveNotice | null>(null)
  const [batchName, setBatchName] = useState('')
  const [selectedBatchId, setSelectedBatchId] = useState('')
  const [batchKind, setBatchKind] = useState<MaterialKind>('other')
  const [uploadResults, setUploadResults] = useState<Array<{
    filename: string
    status: string
    message?: string | null
  }>>([])
  const [collectionName, setCollectionName] = useState('')
  const [collectionDescription, setCollectionDescription] = useState('')
  const [caseName, setCaseName] = useState('')
  const [caseAttributes, setCaseAttributes] = useState('')
  const [relationTarget, setRelationTarget] = useState('')
  const [relationType, setRelationType] = useState<MaterialRelationType>('related')
  const [relationNote, setRelationNote] = useState('')
  const [literatureFormat, setLiteratureFormat] = useState<LiteratureFormat>('bibtex')
  const [doi, setDoi] = useState('')
  const batchFileRef = useRef<HTMLInputElement>(null)
  const literatureFileRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setArchive(await getProfessionalMaterialArchive(taskId))
    } catch (cause) {
      setError({ cause, when: 'loading' })
    } finally {
      setLoading(false)
    }
  }, [taskId])

  useEffect(() => { void refresh() }, [refresh])

  const profile = archive?.profiles.find(
    (item) => item.material_id === selectedMaterial.materialId,
  ) ?? null

  useEffect(() => {
    setDraft(profile ? profileUpdateFrom(profile) : null)
  }, [profile])

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label)
    setError(null)
    setNotice(null)
    try {
      await action()
    } catch (cause) {
      setError({ cause, when: 'action' })
    } finally {
      setBusy(null)
    }
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault()
    if (!draft) return
    await run('profile', async () => {
      await updateProfessionalMaterialProfile(
        taskId, selectedMaterial.materialId, draft,
      )
      await refresh()
      setNotice('profile')
    })
  }

  async function addBatch(event: FormEvent) {
    event.preventDefault()
    if (!batchName.trim()) return
    await run('batch', async () => {
      const created = await createMaterialBatch(taskId, batchName)
      setArchive((current) => current
        ? { ...current, batches: [...current.batches, created] }
        : current)
      setSelectedBatchId(created.batch_id)
      setBatchName('')
      setNotice('batch')
    })
  }

  async function uploadBatchFiles(files: FileList | null) {
    if (!files?.length || !selectedBatchId) return
    await run('upload', async () => {
      const response = await uploadMaterialBatch(
        taskId, selectedBatchId, Array.from(files), batchKind,
      )
      setUploadResults(response.items)
      if (batchFileRef.current) batchFileRef.current.value = ''
      await refresh()
      onMaterialsChanged()
      const failed = response.items.filter((item) => item.status === 'failed').length
      setNotice({ total: response.items.length, failed })
    })
  }

  async function addCollection(event: FormEvent) {
    event.preventDefault()
    if (!collectionName.trim()) return
    await run('collection', async () => {
      const created = await createMaterialCollection(taskId, {
        name: collectionName, description: collectionDescription || null,
      })
      setArchive((current) => current
        ? { ...current, collections: [...current.collections, created] }
        : current)
      setCollectionName('')
      setCollectionDescription('')
      setNotice('collection')
    })
  }

  async function addCase(event: FormEvent) {
    event.preventDefault()
    if (!caseName.trim()) return
    await run('case', async () => {
      const created = await createResearchCase(taskId, {
        name: caseName,
        attributes: parseAttributes(caseAttributes),
        material_ids: [selectedMaterial.materialId],
      })
      setArchive((current) => current
        ? { ...current, cases: [...current.cases, created] }
        : current)
      setCaseName('')
      setCaseAttributes('')
      setNotice('researchCase')
    })
  }

  async function addRelation(event: FormEvent) {
    event.preventDefault()
    if (!relationTarget) return
    await run('relation', async () => {
      const created = await createMaterialRelation(taskId, {
        source_material_id: selectedMaterial.materialId,
        target_material_id: relationTarget,
        relation_type: relationType,
        note: relationNote || null,
      })
      setArchive((current) => current
        ? { ...current, relations: [...current.relations, created] }
        : current)
      setRelationTarget('')
      setRelationNote('')
      setNotice('relation')
    })
  }

  async function importLiterature(file: File | null) {
    if (!file) return
    await run('literature-import', async () => {
      const created = await importLiteratureEntries(taskId, file, literatureFormat)
      if (literatureFileRef.current) literatureFileRef.current.value = ''
      await refresh()
      setNotice({ imported: created.length })
    })
  }

  async function exportLiterature(format: LiteratureFormat) {
    await run(`export-${format}`, async () => {
      const blob = await exportLiteratureEntries(taskId, format)
      const extension = format === 'csl_json' ? 'json' : format === 'bibtex' ? 'bib' : 'ris'
      download(blob, `qunxue-literature.${extension}`)
      setNotice('export')
    })
  }

  async function addByDoi(event: FormEvent) {
    event.preventDefault()
    if (!doi.trim()) return
    await run('doi', async () => {
      const candidate = await resolveDoiMetadata(taskId, doi)
      await createLiteratureEntry(taskId, {
        item_type: candidate.item_type,
        title: candidate.title,
        doi: candidate.doi,
        csl_data: candidate.csl_data,
        attachment_material_ids: [],
        collection_ids: [],
      })
      setDoi('')
      await refresh()
      setNotice('doi')
    })
  }

  if (loading && !archive) {
    return <BrandLoading message={copy.loading} />
  }
  const errorText = error ? failureText(error, copy) : null
  if (!archive || !draft) {
    return (
      <p className="professional-archive__message is-error" role="alert">
        <WarningCircleIcon size={16} />{errorText || copy.unavailable}
      </p>
    )
  }

  // A selection is a draft, not an access decision. Only report the persisted
  // archive flags; external model restrictions say nothing about other searches.
  const inventory = archive.inventory
  const manual = profile?.allows_manual_reading
  const currentRestricted = inventory.restricted_material_ids.includes(selectedMaterial.materialId)
    || profile?.allows_external_model_processing === false
  const currentPending = inventory.pending_deidentification_material_ids.includes(
    selectedMaterial.materialId,
  )
  const otherMaterials = materials.filter(
    (item) => item.materialId !== selectedMaterial.materialId,
  )
  const { inventory: ledger, profile: fields, batch, organize, relation, literature } = copy
  const policyOptions = (values: readonly (keyof ProfessionalArchiveCopy['choices'])[]) =>
    values.map((value) => <option key={value} value={value}>{copy.choices[value]}</option>)

  return (
    <div className="professional-archive">
      <section className="professional-archive__ledger" aria-label={ledger.heading}>
        <header><span>{ledger.heading}</span><strong>{archive.profiles.length} / {materials.length}</strong></header>
        <dl>
          <div><dt>{ledger.catalog}</dt><dd>{inventory.catalog_pending_material_ids.length}</dd></div>
          <div><dt>{ledger.pending}</dt><dd>{inventory.pending_deidentification_material_ids.length}</dd></div>
          <div><dt>{ledger.restricted}</dt><dd>{inventory.restricted_material_ids.length}</dd></div>
          <div><dt>{ledger.duplicates}</dt><dd>{inventory.suspected_duplicate_literature_ids.length}</dd></div>
        </dl>
      </section>

      {currentRestricted || currentPending || manual === false ? (
        <p className="qx-notice-surface professional-archive__guardrail" role="status">
          <ShieldCheckIcon size={17} />
          <span>
            {manual === true ? <strong>{ledger.canRead}</strong> : null}
            {manual === false ? <strong>{ledger.cannotRead}</strong> : null}
            {currentPending ? ledger.deidentificationPending : null}
            {currentPending && currentRestricted ? ' ' : null}
            {currentRestricted ? ledger.externalRestricted : null}
          </span>
        </p>
      ) : null}
      {errorText ? <p className="professional-archive__message is-error" role="alert"><WarningCircleIcon size={15} />{errorText}</p> : null}
      {notice ? (
        <p className="professional-archive__message is-success" role="status">
          <CheckCircleIcon size={15} />{formatArchiveNotice(notice, copy.notices)}
        </p>
      ) : null}

      <form className="professional-archive__profile" onSubmit={saveProfile}>
        <header>
          <div><span>{fields.current}</span><h4>{fields.heading}</h4></div>
          <small>{selectedMaterial.filename}</small>
        </header>
        <div className="professional-archive__form-grid">
          <label>
            <span>{fields.role}</span>
            <select value={draft.research_role} onChange={(event) => setDraft({ ...draft, research_role: event.target.value as typeof draft.research_role })}>
              {policyOptions(RESEARCH_ROLES)}
            </select>
          </label>
          <label>
            <span>{fields.type}</span>
            <input value={draft.specific_type} onChange={(event) => setDraft({ ...draft, specific_type: event.target.value })} placeholder={fields.typeHint} />
          </label>
          <label>
            <span>{fields.stage}</span>
            <select value={draft.stage} onChange={(event) => setDraft({ ...draft, stage: event.target.value as typeof draft.stage })}>
              {policyOptions(RESEARCH_STAGES)}
            </select>
          </label>
          <label>
            <span>{fields.sensitivity}</span>
            <select value={draft.sensitivity} onChange={(event) => setDraft({ ...draft, sensitivity: event.target.value as typeof draft.sensitivity })}>
              {policyOptions(SENSITIVITY_LEVELS)}
            </select>
          </label>
          <label>
            <span>{fields.consent}</span>
            <select value={draft.consent_scope} onChange={(event) => setDraft({ ...draft, consent_scope: event.target.value as typeof draft.consent_scope })}>
              {policyOptions(CONSENT_SCOPES)}
            </select>
          </label>
          <label>
            <span>{fields.deidentification}</span>
            <select value={draft.deidentification_status} onChange={(event) => setDraft({ ...draft, deidentification_status: event.target.value as typeof draft.deidentification_status })}>
              {policyOptions(DEIDENTIFICATION_STATUSES)}
            </select>
          </label>
          <label>
            <span>{fields.processing}</span>
            <select value={draft.model_processing_scope} onChange={(event) => setDraft({ ...draft, model_processing_scope: event.target.value as typeof draft.model_processing_scope })}>
              {policyOptions(MODEL_PROCESSING_SCOPES)}
            </select>
          </label>
          <label>
            <span>{fields.batch}</span>
            <select value={draft.batch_id ?? ''} onChange={(event) => setDraft({ ...draft, batch_id: event.target.value || null })}>
              <option value="">{fields.unassigned}</option>
              {archive.batches.map((item) => <option key={item.batch_id} value={item.batch_id}>{item.name}</option>)}
            </select>
          </label>
          <label className="professional-archive__wide">
            <span>{fields.tags} <small>{fields.separator}</small></span>
            <input
              value={draft.tags.join('，')}
              onChange={(event) => setDraft({ ...draft, tags: event.target.value.split(/[，,]/).map((item) => item.trim()).filter(Boolean) })}
              placeholder={fields.tagsHint}
            />
          </label>
        </div>
        {archive.collections.length ? (
          <fieldset>
            <legend>{fields.collections}</legend>
            {archive.collections.map((item) => (
              <label key={item.collection_id}>
                <input
                  type="checkbox"
                  checked={(draft.collection_ids ?? []).includes(item.collection_id)}
                  onChange={(event) => setDraft({
                    ...draft,
                    collection_ids: event.target.checked
                      ? [...(draft.collection_ids ?? []), item.collection_id]
                      : (draft.collection_ids ?? []).filter((id) => id !== item.collection_id),
                  })}
                />
                {item.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <footer><button type="submit" disabled={busy === 'profile'}>{busy === 'profile' ? fields.saving : fields.save}</button></footer>
      </form>

      <div className="professional-archive__operations">
        <section>
          <header><FileArrowUpIcon size={17} /><div><strong>{batch.heading}</strong><small>{batch.help}</small></div></header>
          <form onSubmit={addBatch}>
            <input aria-label={batch.name} value={batchName} onChange={(event) => setBatchName(event.target.value)} placeholder={batch.hint} />
            <button disabled={!batchName.trim() || busy === 'batch'}>{batch.create}</button>
          </form>
          <div className="professional-archive__inline-controls">
            <select aria-label={batch.select} value={selectedBatchId} onChange={(event) => setSelectedBatchId(event.target.value)}>
              <option value="">{batch.select}</option>
              {archive.batches.map((item) => <option key={item.batch_id} value={item.batch_id}>{item.name}</option>)}
            </select>
            <select aria-label={batch.kind} value={batchKind} onChange={(event) => setBatchKind(event.target.value as MaterialKind)}>
              {BATCH_KINDS.map((value) => <option key={value} value={value}>{batch.kinds[value]}</option>)}
            </select>
            <button type="button" disabled={!selectedBatchId || busy === 'upload'} onClick={() => batchFileRef.current?.click()}>
              {busy === 'upload' ? batch.uploading : batch.files}
            </button>
            <input ref={batchFileRef} hidden multiple type="file" onChange={(event) => { void uploadBatchFiles(event.target.files) }} />
          </div>
          {uploadResults.length ? (
            <ul className="professional-archive__results">
              {uploadResults.map((item, index) => (
                <li key={`${item.filename}:${index}`} data-status={item.status}>
                  <span>{item.filename}</span>
                  <small>{item.status === 'created' ? batch.created : item.message || batch.failed}</small>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section>
          <header><FolderPlusIcon size={17} /><div><strong>{organize.heading}</strong><small>{organize.help}</small></div></header>
          <form onSubmit={addCollection}>
            <input aria-label={organize.name} value={collectionName} onChange={(event) => setCollectionName(event.target.value)} placeholder={organize.name} />
            <input aria-label={organize.description} value={collectionDescription} onChange={(event) => setCollectionDescription(event.target.value)} placeholder={organize.optional} />
            <button disabled={!collectionName.trim() || busy === 'collection'}>{organize.create}</button>
          </form>
          <form onSubmit={addCase}>
            <input aria-label={organize.caseName} value={caseName} onChange={(event) => setCaseName(event.target.value)} placeholder={organize.caseName} />
            <input aria-label={organize.attributes} value={caseAttributes} onChange={(event) => setCaseAttributes(event.target.value)} placeholder={organize.attributesHint} />
            <button disabled={!caseName.trim() || busy === 'case'}>{organize.link}</button>
          </form>
          <div className="professional-archive__index">
            <span>{organize.collections(archive.collections.length)}</span>
            <span>{organize.cases(archive.cases.length)}</span>
          </div>
        </section>

        <section>
          <header><LinkSimpleIcon size={17} /><div><strong>{relation.heading}</strong><small>{relation.help}</small></div></header>
          <form onSubmit={addRelation}>
            <select aria-label={relation.material} value={relationTarget} onChange={(event) => setRelationTarget(event.target.value)}>
              <option value="">{relation.choose}</option>
              {otherMaterials.map((item) => <option key={item.materialId} value={item.materialId}>{item.filename}</option>)}
            </select>
            <select aria-label={relation.kind} value={relationType} onChange={(event) => setRelationType(event.target.value as MaterialRelationType)}>
              {MATERIAL_RELATION_TYPES.map((value) => <option key={value} value={value}>{relation.labels[value]}</option>)}
            </select>
            <input aria-label={relation.note} value={relationNote} onChange={(event) => setRelationNote(event.target.value)} placeholder={organize.optional} />
            <button disabled={!relationTarget || busy === 'relation'}>{relation.save}</button>
          </form>
          <div className="professional-archive__index"><span>{relation.count(archive.relations.length)}</span></div>
        </section>

        <section>
          <header><BookOpenTextIcon size={17} /><div><strong>{literature.heading}</strong><small>{literature.help}</small></div></header>
          <form onSubmit={addByDoi}>
            <input aria-label="DOI" value={doi} onChange={(event) => setDoi(event.target.value)} placeholder={literature.doiHint} />
            <button disabled={!doi.trim() || busy === 'doi'}>{literature.check}</button>
          </form>
          <div className="professional-archive__inline-controls">
            <select aria-label={literature.format} value={literatureFormat} onChange={(event) => setLiteratureFormat(event.target.value as LiteratureFormat)}>
              <option value="bibtex">BibTeX</option><option value="ris">RIS</option><option value="csl_json">CSL-JSON</option>
            </select>
            <button type="button" onClick={() => literatureFileRef.current?.click()} disabled={busy === 'literature-import'}>{literature.import}</button>
            <input ref={literatureFileRef} hidden type="file" onChange={(event) => { void importLiterature(event.target.files?.[0] ?? null) }} />
            <button type="button" onClick={() => { void exportLiterature(literatureFormat) }}><ArrowDownIcon size={14} />{literature.export}</button>
          </div>
          <div className="professional-archive__index">
            <span>{literature.entries(archive.literature.length)}</span>
            <span>{literature.review(archive.duplicate_hints.length)}</span>
          </div>
          {archive.duplicate_hints.length ? (
            <ul className="professional-archive__duplicates">
              {archive.duplicate_hints.map((item) => (
                <li key={`${item.literature_id}:${item.candidate_id}`}>{literature.duplicate(item.reasons)}</li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </div>
  )
}
