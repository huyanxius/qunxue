import { Markdown } from '@tiptap/markdown'
import { useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'

export type ResearchSectionEditor = ReturnType<typeof useEditor>

type SectionVisit = { editor: ResearchSectionEditor }
type SectionEditorOptions = {
  documentLineage: symbol
  sectionId: string | undefined
  initialMarkdown: string
  hydrationMarkdown: string
  restoring: boolean
  readOnly: boolean
  preserveLocalContent: (markdown: string) => boolean
  onMarkdownChange: (markdown: string) => void
  onHydrated: () => void
}

/** One active section owns the editor and its history. Document saves own a separate lifetime. */
export function useResearchSectionEditor({
  documentLineage, sectionId, initialMarkdown, hydrationMarkdown, restoring, readOnly,
  preserveLocalContent, onMarkdownChange, onHydrated,
}: SectionEditorOptions) {
  // A saved revision or a canonical URL update is still the same active section.
  // A different section gets its own editor, even when the text is identical.
  const visit = useMemo<SectionVisit>(() => ({ editor: null }), [documentLineage, sectionId])
  const activeVisit = useRef<SectionVisit | null>(visit)
  useLayoutEffect(() => {
    activeVisit.current = visit
    return () => { activeVisit.current = null }
  }, [visit])

  const instance = useEditor({
    extensions: [StarterKit, Markdown],
    content: initialMarkdown,
    contentType: 'markdown',
    immediatelyRender: false,
    editorProps: { attributes: { 'aria-labelledby': 'research-document-heading' } },
    onBeforeCreate: ({ editor }) => { visit.editor = editor },
    onUpdate: ({ editor }) => {
      if (activeVisit.current !== visit || visit.editor !== editor || readOnly) return
      onMarkdownChange(editor.getMarkdown())
    },
  }, [visit])
  // useEditor may still report the outgoing instance until it installs the new one.
  const editor = visit.editor === instance ? instance : null

  useEffect(() => {
    if (!editor || !sectionId || activeVisit.current !== visit) return
    const markdown = editor.getMarkdown()
    if (!restoring && preserveLocalContent(markdown)) return
    // Server hydration is not an undoable user edit. If the text is already
    // current, keep the live selection and the active section's undo history.
    if (markdown !== hydrationMarkdown) {
      editor.chain().setMeta('addToHistory', false).setContent(hydrationMarkdown, { contentType: 'markdown', emitUpdate: false }).run()
    }
    if (restoring) editor.commands.focus('start')
    onHydrated()
  }, [editor, hydrationMarkdown, onHydrated, preserveLocalContent, restoring, sectionId, visit])

  useLayoutEffect(() => {
    if (editor && editor.isEditable === readOnly) editor.setEditable(!readOnly, false)
  }, [editor, readOnly])

  return editor
}
