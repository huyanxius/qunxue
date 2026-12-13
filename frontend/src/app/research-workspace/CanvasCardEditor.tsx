import { useMemo, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { canvasSuggestions } from '../../modules/research-agent'
import { getCanvasCardCopy } from './canvasCardCopy'
import { useCanvasCardSession, type CanvasCardEditorProps } from './canvasCardSession'

type Props = CanvasCardEditorProps & {
  suggestions?: ReturnType<typeof canvasSuggestions>
}

export function CanvasCardEditor(props: Props) {
  const { conversation, node, suggestions } = props
  const copy = getCanvasCardCopy(useAppLocale().locale)
  const { draft, pending, error, notice, begin, update, cancel, submit } = useCanvasCardSession(props)
  const [dismissed, setDismissed] = useState<string[]>([])
  const available = useMemo(
    () => suggestions ?? canvasSuggestions(conversation, node),
    [conversation, node, suggestions],
  )
  const suggestion = available.find((item) => !dismissed.includes(item.key))
  const busy = pending !== null

  return (
    <div className="canvas-card-editor">
      {draft ? (
        <form onSubmit={(event) => { event.preventDefault(); void submit('save') }}>
          <label>
            {copy.title}
            <input aria-label={copy.title} value={draft.title} required maxLength={240} disabled={busy}
              onChange={(event) => update({ title: event.target.value })} />
          </label>
          <label>
            {copy.summary}
            <textarea aria-label={copy.summary} value={draft.summary} maxLength={1200} rows={6} disabled={busy}
              onChange={(event) => update({ summary: event.target.value })} />
          </label>
          <p>{copy.evidence}</p>
          <div className="canvas-card-editor__actions">
            <button type="submit" disabled={busy || !draft.title.trim()}>
              {pending === 'save' ? copy.saving : copy.save}
            </button>
            <button type="button" disabled={busy} onClick={cancel}>{copy.cancel}</button>
          </div>
        </form>
      ) : <button type="button" onClick={() => begin(node)}>{copy.edit}</button>}
      {error || pending === 'reload' ? (
        <div role="alert">
          {error ? <p>{error.detail ?? copy[error.kind]}</p> : null}
          <button type="button" disabled={busy} onClick={() => { void submit('reload') }}>
            {pending === 'reload' ? copy.reloading : copy.reload}
          </button>
        </div>
      ) : null}
      {notice ? <p role="status">{copy[notice]}</p> : null}
      {!draft && suggestion ? (
        <section className="canvas-card-editor__suggestion" aria-label={copy.suggestion}>
          <span>{copy.awaitingReview}</span>
          <h4>{suggestion.title}</h4>
          <p>{suggestion.summary}</p>
          <div className="canvas-card-editor__actions">
            <button type="button" onClick={() => begin(suggestion)}>{copy.review}</button>
            <button type="button" onClick={() => setDismissed((keys) => [...keys, suggestion.key])}>{copy.dismiss}</button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
