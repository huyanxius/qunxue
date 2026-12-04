import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useReducedMotion } from '../../../styles/useReducedMotion'
import { DocumentSourceSegment, DocumentSourceView, DocumentWorkspace } from '../../research-materials'
import type { TeachingSource } from '../teachingApi'

export function TeacherSources({ source, selected, loading = false, unavailable = false }: {
  source: TeachingSource | null; selected: string | null; loading?: boolean; unavailable?: boolean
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
      note={unavailable ? { tone: 'plain', text: '原文未能读取。' } : null} onPageChange={() => {}} railLabel="原文">
      {source?.items.map((item, i) => <section key={item.material_id ?? item.document_id ?? i}>
        <h3>{item.title}</h3>
        {item.segments.map((segment, ordinal) => <DocumentSourceSegment key={segment.segment_id}
          segment={{ segmentId: segment.segment_id, materialId: item.material_id ?? item.document_id ?? '', parseId: '', ordinal,
            kind: 'paragraph', text: segment.text, locator: { page: null, headingPath: [], paragraph: ordinal + 1, lineStart: null, lineEnd: null, charStart: null, charEnd: null } }}
          selected={selected === segment.segment_id} rail={null} railLabel="原文" line={String(ordinal + 1)}
          register={(id, node) => { if (id === selected) target.current = node }}
          onSelect={() => {}}>{segment.text}</DocumentSourceSegment>)}
      </section>)}
    </DocumentSourceView>
  </DocumentWorkspace>
}
