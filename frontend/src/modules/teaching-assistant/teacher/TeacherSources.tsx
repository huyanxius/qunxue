import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useReducedMotion } from '../../../styles/useReducedMotion'
import { DocumentSourceSegment, DocumentSourceView, DocumentWorkspace } from '../../research-materials'
import type { TeachingSource } from '../teachingApi'
import '../../../ui/document-reader.css'
import { teacherPreparationCopy, type TeacherLessonSourceCopy } from './teacherPreparationCopy'

export function TeacherSources({ source, selected, loading = false, unavailable = false,
  copy = teacherPreparationCopy['zh-CN'].lesson.sourceReader }: {
  source: TeachingSource | null; selected: string | null; loading?: boolean; unavailable?: boolean; copy?: TeacherLessonSourceCopy
}) {
  const target = useRef<HTMLElement | null>(null)
  const reducedMotion = useReducedMotion()
  const locateSelected = useEffectEvent(() => {
    target.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' })
  })

  // Preference changes only affect the next source selection, not the current reader position.
  useLayoutEffect(() => {
    if (source && selected) locateSelected()
  }, [source, selected])

  return <DocumentWorkspace workspace={false}>
    <DocumentSourceView loading={loading} empty={source?.items.length === 0}
      note={unavailable ? { tone: 'plain', text: copy.unavailable } : null} onPageChange={() => {}} railLabel={copy.original}>
      {source?.items.map((item, i) => <section key={item.material_id ?? item.document_id ?? i}>
        <h3>{item.title}</h3>
        {item.segments.map((segment, ordinal) => <DocumentSourceSegment key={segment.segment_id}
          segment={{ segmentId: segment.segment_id, materialId: item.material_id ?? item.document_id ?? '', parseId: '', ordinal,
            kind: 'paragraph', text: segment.text, locator: { page: null, headingPath: [], paragraph: ordinal + 1, lineStart: null, lineEnd: null, charStart: null, charEnd: null } }}
          selected={selected === segment.segment_id} rail={null} railLabel={copy.original} line={String(ordinal + 1)}
          register={(id, node) => { if (id === selected) target.current = node }}
          onSelect={() => {}}>{segment.text}</DocumentSourceSegment>)}
      </section>)}
    </DocumentSourceView>
  </DocumentWorkspace>
}
