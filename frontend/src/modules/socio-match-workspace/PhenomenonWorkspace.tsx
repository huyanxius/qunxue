import { BrandLoading } from '../../ui/BrandLoading'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'

import { usePrivateQueryKey } from '../../query/privateQueryKey'
import {
  confirmEditedPhenomenonViaApi,
  listPhenomenonExamplesViaApi,
  phenomenonStartFailureMessage,
  restorePhenomenonViaApi,
  startMaterialViaApi,
  startPhenomenonViaApi,
} from './researchTaskApi'
import type {
  PhenomenonCandidate,
  PhenomenonExample,
  PhenomenonSnapshot,
  SeedTheoryStart,
} from './researchTaskModel'
import './workspace.css'

type EntryMethod = 'direct' | 'material'

function maskContacts(text: string) {
  return text
    .replace(/[\w.+%-]{1,64}@[\w.-]{1,253}\.[a-z]{2,63}\b/gi, '[邮箱]')
    .replace(/(?<!\d)(?:\+86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g, '[手机号]')
}

interface NewResearchPageProps {
  readonly onStarted: (taskId: string) => void
  readonly seedTheory?: SeedTheoryStart | null
}

export function NewResearchPage({ onStarted, seedTheory = null }: NewResearchPageProps) {
  const [method, setMethod] = useState<EntryMethod>('direct')
  const [phenomenon, setPhenomenon] = useState('')
  const [researchIntent, setResearchIntent] = useState('')
  const [context, setContext] = useState('')
  const [exampleSource, setExampleSource] = useState<string | null>(null)
  const [pastedText, setPastedText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [consents, setConsents] = useState([false, false, false, false])
  const [maskEnabled, setMaskEnabled] = useState(false)
  const materialText = maskEnabled ? maskContacts(pastedText) : pastedText
  const canSubmitMaterial = Boolean(file || materialText.trim()) && consents.every(Boolean)
  const examples = useQuery({
    queryKey: ['phenomenon-examples'],
    queryFn: listPhenomenonExamplesViaApi,
    retry: false,
  })
  const directStart = useMutation({
    mutationFn: startPhenomenonViaApi,
    onSuccess: (result) => onStarted(result.taskId),
  })
  const materialStart = useMutation({
    mutationFn: startMaterialViaApi,
    onSuccess: (result) => onStarted(result.taskId),
  })

  function fillExample(example: PhenomenonExample) {
    setPhenomenon(example.phenomenon)
    setResearchIntent(example.researchIntent ?? '')
    setContext(example.context ?? '')
    setExampleSource(example.exampleId)
  }

  function submitDirect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    directStart.mutate({
      phenomenon: phenomenon.trim(),
      researchIntent: researchIntent.trim(),
      context: context.trim(),
      seedTheory,
    })
  }

  function submitMaterial(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmitMaterial || materialStart.isPending) return
    materialStart.mutate({
      pastedText: file ? '' : materialText.trim(),
      file,
      researchIntent: researchIntent.trim(),
      context: context.trim(),
      processingPolicyVersion: '2026-08-08',
      seedTheory,
    })
  }

  const setConsent = (index: number, checked: boolean) => {
    setConsents((current) => current.map((value, item) => item === index ? checked : value))
  }

  return (
    <section className="research-entry">
      {seedTheory?.name ? <p className="seed-clue">起始线索：{seedTheory.name}</p> : null}
      <nav className="entry-methods" aria-label="研究进入方式">
        <button type="button" aria-pressed={method === 'direct'} onClick={() => {
          setMethod('direct')
          setFile(null)
          setConsents([false, false, false, false])
        }}>直接输入</button>
        <button type="button" aria-pressed={method === 'material'} onClick={() => setMethod('material')}>单份材料</button>
      </nav>

      {method === 'direct' ? (
        <form className="phenomenon-form" onSubmit={submitDirect}>
          <label htmlFor="direct-phenomenon">你观察到的现象</label>
          <textarea
            id="direct-phenomenon"
            value={phenomenon}
            onChange={(event) => {
              setPhenomenon(event.target.value)
              setExampleSource(null)
            }}
            placeholder="一句观察、一段描述、一个初步问题或研究困惑"
            required
            rows={6}
          />
          <details className="research-entry__details">
            <summary>补充研究意图与语境（可选）</summary>
            <div>
              <label htmlFor="direct-intent">你希望理解什么</label>
              <textarea id="direct-intent" value={researchIntent} onChange={(event) => setResearchIntent(event.target.value)} rows={2} />
              <label htmlFor="direct-context">对象、地点或时间范围</label>
              <textarea id="direct-context" value={context} onChange={(event) => setContext(event.target.value)} rows={2} />
            </div>
          </details>
          <article className={`content-mark content-mark--${exampleSource ? 'analysis' : 'user'}`}>
            <span className="content-mark__label">
              {exampleSource ? '系统分析' : '用户内容'}
            </span>
            <p>{exampleSource ? '当前内容来自内置案例' : '当前内容由你输入'}</p>
          </article>
          <button type="submit" disabled={directStart.isPending || !phenomenon.trim()}>
            {directStart.isPending ? '正在生成候选…' : '生成可编辑候选'}
          </button>
          {directStart.isError ? (
            <p role="alert">{phenomenonStartFailureMessage(directStart.error)}</p>
          ) : null}
          <section className="example-list" aria-label="内置案例">
            <h2>也可以从内置案例开始</h2>
            {examples.isPending ? <BrandLoading compact message="正在加载案例…" /> : null}
            {examples.data?.map((example) => (
              <button key={example.exampleId} type="button" onClick={() => fillExample(example)}>{example.title}</button>
            ))}
          </section>
        </form>
      ) : null}

      {method === 'material' ? (
        <form className="phenomenon-form" onSubmit={submitMaterial}>
          <label htmlFor="material-text">粘贴去标识化材料</label>
          <textarea id="material-text" rows={8} value={materialText} readOnly={maskEnabled} disabled={file !== null}
            onChange={(event) => {
              setPastedText(event.target.value)
              setConsents([false, false, false, false])
            }} />
          {!file && pastedText.trim() ? (
            <label><input type="checkbox" checked={maskEnabled} onChange={(event) => {
              setMaskEnabled(event.target.checked)
              setConsents([false, false, false, false])
            }} />本地遮盖常见邮箱和中国大陆手机号（取消可继续编辑，仍需人工核对）</label>
          ) : null}
          <label htmlFor="material-file">或上传一份 TXT / DOCX</label>
          <input id="material-file" type="file" accept=".txt,.docx,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setConsents([false, false, false, false])
          }} />
          <fieldset className="processing-consents">
            <legend>提交前确认</legend>
            <label><input type="checkbox" checked={consents[0]} onChange={(event) => setConsent(0, event.target.checked)} />我确认材料已去标识化</label>
            <label><input type="checkbox" checked={consents[1]} onChange={(event) => setConsent(1, event.target.checked)} />我有权处理并提交这份材料</label>
            <label><input type="checkbox" checked={consents[2]} onChange={(event) => setConsent(2, event.target.checked)} />我知悉材料可能由外部模型服务处理</label>
            <label><input type="checkbox" checked={consents[3]} onChange={(event) => setConsent(3, event.target.checked)} />我同意当前处理政策版本</label>
          </fieldset>
          <button type="submit" disabled={materialStart.isPending || !canSubmitMaterial}>
            {materialStart.isPending ? '正在提取候选…' : '提取现象候选'}
          </button>
          {materialStart.isError ? <p role="alert">材料处理失败，请检查文件与确认项。</p> : null}
        </form>
      ) : null}

    </section>
  )
}

function originLabel(candidate: PhenomenonCandidate) {
  return candidate.contentOrigin === 'user_modified' ? '用户修改' : '系统生成'
}

export function PhenomenonWorkspace({ taskId }: { readonly taskId: string }) {
  const restored = useQuery({
    queryKey: usePrivateQueryKey('phenomenon', taskId),
    queryFn: ({ signal }) => restorePhenomenonViaApi(taskId, signal),
    retry: false,
  })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [phenomenon, setPhenomenon] = useState('')
  const [researchIntent, setResearchIntent] = useState('')
  const [context, setContext] = useState('')
  const [confirmed, setConfirmed] = useState<PhenomenonSnapshot | null>(null)
  const [confirmedAsUserModified, setConfirmedAsUserModified] = useState(false)
  const selected = restored.data?.candidates.find((item) => item.candidateId === selectedId)
    ?? restored.data?.candidate

  useEffect(() => {
    if (!selected) return
    setSelectedId(selected.candidateId)
    setPhenomenon(selected.phenomenon)
    setResearchIntent(selected.researchIntent ?? '')
    setContext(selected.context ?? '')
    setConfirmed(restored.data?.snapshot ?? null)
  }, [selected, restored.data?.snapshot])

  const confirmation = useMutation({
    mutationFn: async () => {
      const values = { phenomenon, researchIntent, context }
      const modified = phenomenon.trim() !== selected!.phenomenon
        || (researchIntent.trim() || null) !== selected!.researchIntent
        || (context.trim() || null) !== selected!.context
      return {
        snapshot: await confirmEditedPhenomenonViaApi(selected!, values),
        modified,
      }
    },
    onSuccess: ({ snapshot, modified }) => {
      setConfirmedAsUserModified(modified)
      setConfirmed(snapshot)
    },
  })

  if (restored.isPending) return <BrandLoading message="正在恢复现象候选…" />
  if (restored.isError || !restored.data || !selected) return <p role="alert">暂时无法恢复这条现象候选。</p>

  const seed = restored.data.seedTheory
  if (confirmed) {
    return (
      <section className="confirmed-phenomenon">
        {seed ? <p className="seed-clue">起始线索：{seed.name}</p> : null}
        <p className="eyebrow">现象已经确认并保存</p>
        <p className="origin-badge">{confirmedAsUserModified ? '用户修改' : originLabel(selected)}</p>
        <h2>{confirmed.phenomenon}</h2>
        <p>刷新页面后仍会从后端快照恢复。</p>
        <p className="snapshot-hash">快照 {confirmed.contentHash.slice(0, 12)}</p>
        {selected.evidence.map((item) => (
          <p key={item.evidenceRefId}><strong>{item.sourceDescription ?? item.evidenceRefId}</strong>{item.locator ? ` · ${item.locator}` : ''} · {item.useBoundary}</p>
        ))}
        <p>理论匹配将在下一模块开放。</p>
        <a className="text-link" href="/app?research=all">返回工作台</a>
      </section>
    )
  }

  return (
    <section className="phenomenon-workspace">
      {seed ? <p className="seed-clue">起始线索：{seed.name}</p> : null}
      {restored.data.candidates.length > 1 ? (
        <nav className="candidate-tabs" aria-label="现象候选">
          {restored.data.candidates.map((item, index) => (
            <button type="button" key={item.candidateId} aria-pressed={item.candidateId === selected.candidateId} onClick={() => setSelectedId(item.candidateId)}>候选 {index + 1}</button>
          ))}
        </nav>
      ) : null}
      <form className="phenomenon-form" onSubmit={(event) => { event.preventDefault(); confirmation.mutate() }}>
        <p className="origin-badge">{originLabel(selected)}</p>
        <p className="model-badge">{selected.modelLabel}</p>
        <label htmlFor="candidate-phenomenon">现象表述</label>
        <textarea id="candidate-phenomenon" rows={5} value={phenomenon} onChange={(event) => setPhenomenon(event.target.value)} required />
        <label htmlFor="research-intent">研究意图（可选）</label>
        <textarea id="research-intent" rows={3} value={researchIntent} onChange={(event) => setResearchIntent(event.target.value)} />
        <label htmlFor="phenomenon-context">语境（可选）</label>
        <textarea id="phenomenon-context" rows={3} value={context} onChange={(event) => setContext(event.target.value)} />
        <section className="evidence-card" aria-label="依据来源">
          <h2>依据来源</h2>
          {selected.evidence.map((item) => (
            <article key={item.evidenceRefId}>
              <strong>{item.sourceDescription ?? item.evidenceRefId}{item.locator ? ` · ${item.locator}` : ''}</strong>
              <p>{item.excerpt}</p>
              <small>{item.useBoundary}</small>
            </article>
          ))}
          {selected.missingInformation.length ? <p>仍缺：{selected.missingInformation.join('、')}</p> : null}
          <p>来源追溯：{selected.sourceTraceability === 'traceable' ? '可追溯' : '不完整'}</p>
        </section>
        <button type="submit" disabled={confirmation.isPending || !phenomenon.trim()}>{confirmation.isPending ? '正在确认…' : '确认这个现象'}</button>
        {confirmation.isError ? <p role="alert">确认失败，修改内容仍保留在页面中。</p> : null}
        <div className="next-step-gate">
          <button type="button" disabled>进入理论匹配</button>
          <p>确认现象后才能进入理论匹配</p>
        </div>
      </form>
    </section>
  )
}
