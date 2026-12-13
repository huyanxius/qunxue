import { learningControls } from '../../../ui/learningControls'
import { useEffect, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { useAppLocale } from '../../../i18n/appLocale'
import { teacherPreparationCopy } from './teacherPreparationCopy'
import { downloadTeachingDocument } from './teachingExport'
import type { TeachingActivity } from '../teachingApi'


export function LessonEditor({ activity, busy, onSave, onRevise, onDirty }: {
  activity: TeachingActivity; busy: boolean; onSave: (markdown: string) => Promise<void>
  onRevise: (markdown: string, instruction: string, selected: string) => Promise<void>
  onDirty: (value: boolean) => void
}) {
  const copy = teacherPreparationCopy[useAppLocale().locale].editor
  const [dirty, setDirty] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const markdown = activity.result?.markdown ?? ''
  const editor = useEditor({ extensions: [StarterKit, Markdown], content: markdown, contentType: 'markdown',
    immediatelyRender: false,
    editorProps: { attributes: { 'aria-label': copy.body, class: 'research-document-editor' } },
    onUpdate: () => { setDirty(true); onDirty(true) },
    onSelectionUpdate: ({ editor: value }) => {
      const { from, to } = value.state.selection
      if (from !== to) setSelected(value.state.doc.textBetween(from, to, '\n'))
    },
  })
  useEffect(() => {
    editor?.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false })
    setDirty(false); onDirty(false); setSelected('')
  }, [activity.id, markdown, editor, onDirty])
  const content = () => editor?.getMarkdown() ?? markdown
  async function action(operation: () => Promise<void>) {
    setError('')
    try { await operation() } catch (reason) { setError(reason instanceof Error ? reason.message : copy.problem) }
  }
  const minuteMatches = [...markdown.matchAll(/(\d+)\s*分钟/g)].map((match) => Number(match[1]))
  const total = minuteMatches.reduce((sum, value) => sum + value, 0)
  return <section aria-label={copy.name} className="teaching-manuscript">
    <div className={learningControls.actions} role="toolbar" aria-label={copy.formatting}>
      <button type="button" className={learningControls.textButton} onClick={() => editor?.chain().focus().toggleBold().run()}>{copy.bold}</button>
      <button type="button" className={learningControls.textButton} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>{copy.subheading}</button>
      <button type="button" className={learningControls.textButton} onClick={() => editor?.chain().focus().toggleBulletList().run()}>{copy.list}</button>
      <button type="button" className="research-hub__new" disabled={busy || !dirty} onClick={() => void action(() => onSave(content()))}>{copy.save}</button>
      <button type="button" className="qx-button" disabled={busy || dirty} onClick={() => void action(() => downloadTeachingDocument(activity.input.title || '课堂教案', markdown))}>{copy.download}</button>
    </div>
    <p className={learningControls.hint}>{dirty ? copy.unsaved : copy.saved(activity.version)} · {copy.selectForRevision}</p>
    {minuteMatches.length > 0 && total !== activity.input.duration_minutes && <p role="status">{copy.durationWarning(total, activity.input.duration_minutes ?? '')}</p>}
    <EditorContent editor={editor} />
    <div className={learningControls.form}>
      <label>{copy.instruction}<textarea className={learningControls.field} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={copy.instructionExample} /></label>
      {selected && <p>{copy.selection(selected.slice(0, 160))} <button type="button" className={learningControls.textButton} onClick={() => setSelected('')}>{copy.clearSelection}</button></p>}
      <button type="button" className="qx-button" disabled={busy || !instruction.trim()} onClick={() => void action(() => onRevise(content(), instruction, selected))}>{copy.revise}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </section>
}
