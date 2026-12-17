export type CollaborationPanel = 'evidence' | 'analysis' | 'agent'
export type ReaderSidebar = 'chapters' | 'codes'

type ReaderViews = Readonly<{
  panel: CollaborationPanel
  sidebarTab: ReaderSidebar
  inspectorMode: 'empty' | 'evidence' | 'code' | 'retrieved'
  selectedAnnotationId: string | null
  selectedCodeId: string | null
}>

type ReaderViewCommand =
  | { type: 'choose-panel'; panel: CollaborationPanel }
  | { type: 'choose-sidebar'; tab: ReaderSidebar }
  | { type: 'show-annotation'; annotationId: string; codeId: string | null }
  | { type: 'show-code'; codeId: string }
  | { type: 'show-retrieval' }
  | { type: 'close-inspector'; clear: 'nothing' | 'annotation' | 'selection' }
  | { type: 'discard-stale-selection'; annotationId: string | null; codeId: string | null }

export const initialReaderViews: ReaderViews = {
  panel: 'evidence',
  sidebarTab: 'chapters',
  inspectorMode: 'empty',
  selectedAnnotationId: null,
  selectedCodeId: null,
}

/** Opening an inspector and showing its pane are the same user operation. */
export function updateReaderViews(views: ReaderViews, command: ReaderViewCommand): ReaderViews {
  switch (command.type) {
    case 'choose-panel':
      return views.panel === command.panel ? views : { ...views, panel: command.panel }
    case 'choose-sidebar':
      return views.sidebarTab === command.tab ? views : { ...views, sidebarTab: command.tab }
    case 'show-annotation':
      return {
        ...views, panel: 'evidence', inspectorMode: 'evidence',
        selectedAnnotationId: command.annotationId, selectedCodeId: command.codeId,
      }
    case 'show-code':
      return { ...views, panel: 'evidence', inspectorMode: 'code', selectedCodeId: command.codeId }
    case 'show-retrieval':
      return { ...views, panel: 'evidence', inspectorMode: 'retrieved', selectedAnnotationId: null, selectedCodeId: null }
    case 'close-inspector':
      return {
        ...views,
        inspectorMode: 'empty',
        selectedAnnotationId: command.clear === 'nothing' ? views.selectedAnnotationId : null,
        selectedCodeId: command.clear === 'selection' ? null : views.selectedCodeId,
      }
    case 'discard-stale-selection': {
      const dropAnnotation = command.annotationId !== null && views.selectedAnnotationId === command.annotationId
      const dropCode = command.codeId !== null && views.selectedCodeId === command.codeId
      if (!dropAnnotation && !dropCode) return views
      return {
        ...views,
        inspectorMode: dropAnnotation && views.inspectorMode === 'evidence' ? 'empty' : views.inspectorMode,
        selectedAnnotationId: dropAnnotation ? null : views.selectedAnnotationId,
        selectedCodeId: dropCode ? null : views.selectedCodeId,
      }
    }
  }
}
