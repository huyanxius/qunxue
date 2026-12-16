import { Suspense, lazy, useLayoutEffect, useRef } from 'react'
import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import type { MaterialReaderViewProps } from './MaterialReaderView'
import type { ResearchAnalysisPanelProps } from './ResearchAnalysisPanel'
import type { ResearchMaterialsPanelProps } from './ResearchMaterialsPanel'

function OpenPanelFeedback({ analysis = false, failed = false, canReload = false, onClose, workspaceNavigation }: {
  analysis?: boolean
  failed?: boolean
  canReload?: boolean
  onClose?: ResearchMaterialsPanelProps['onClose']
  workspaceNavigation?: ResearchMaterialsPanelProps['workspaceNavigation']
}) {
  const { text } = useAppLocale()
  const retry = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => { if (failed && canReload) retry.current?.focus() }, [failed, canReload])
  const normalCopy = analysis
    ? text('正在打开材料分析…', 'Opening material analysis…')
    : text('正在打开材料工作区…', 'Opening research materials…')
  const errorCopy = analysis
    ? text('材料分析暂时打不开', 'Couldn’t open material analysis')
    : text('材料工作区暂时打不开', 'Couldn’t open research materials')

  return <section className="state-panel">
    {workspaceNavigation}
    {failed
      ? <section role="alert" className="state-panel">
          <h2>{errorCopy}</h2>
          <p>{canReload
            ? text('重新加载会清除本页未保存的输入。也可以先使用其他工具。', 'Reloading clears unsaved input on this page. You can use another tool instead.')
            : text('可以返回当前工作区，继续处理未保存的内容。', 'Return to your workspace to continue editing unsaved work.')}</p>
          {/* A fresh document clears React.lazy's cached rejection. A failed
              embedded or modal import must not offer to reload its live owner. */}
          {canReload ? <a ref={retry} href="" className="state-panel__action">{text('重新加载页面', 'Reload page')}</a> : null}
        </section>
      : <BrandLoading compact message={normalCopy} />}
    {onClose ? <button className="qx-button" type="button" onClick={onClose}>{text('关闭材料', 'Close materials')}</button> : null}
  </section>
}

function MaterialsImportFailure({ onClose, presentation, workspaceNavigation }: ResearchMaterialsPanelProps) {
  return <OpenPanelFeedback failed canReload={presentation === 'workspace' && !onClose} onClose={onClose} workspaceNavigation={workspaceNavigation} />
}

function ReaderImportFailure({ onBack, workspaceNavigation }: MaterialReaderViewProps) {
  return <OpenPanelFeedback failed onClose={onBack} workspaceNavigation={workspaceNavigation} />
}

function AnalysisImportFailure({ embedded }: ResearchAnalysisPanelProps) {
  return <OpenPanelFeedback failed analysis canReload={!embedded} />
}

// Do not evaluate the private editor or its CSS merely to format a source
// locator or render a read-only document. Vite resolves each chunk and its
// stylesheet before React mounts the corresponding panel.
const MaterialPanel = lazy(() => import('./ResearchMaterialsPanel').then(
  ({ ResearchMaterialsPanel }) => ({ default: ResearchMaterialsPanel }),
  () => ({ default: MaterialsImportFailure }),
))
const AnalysisPanel = lazy(() => import('./ResearchAnalysisPanel').then(
  ({ ResearchAnalysisPanel }) => ({ default: ResearchAnalysisPanel }),
  () => ({ default: AnalysisImportFailure }),
))

// Retain the barrel's compatibility export without evaluating the whole
// coded workbench when an outside owner only uses DocumentSourceView.
const StandaloneCodedReader = lazy(() => import('./MaterialReaderView').then(
  ({ MaterialReaderView }) => ({ default: MaterialReaderView }),
  () => ({ default: ReaderImportFailure }),
))

export function MaterialReaderView(props: MaterialReaderViewProps) {
  return <Suspense fallback={<OpenPanelFeedback onClose={props.onBack} workspaceNavigation={props.workspaceNavigation} />}>
    <StandaloneCodedReader {...props} />
  </Suspense>
}

export function ResearchMaterialsPanel(props: ResearchMaterialsPanelProps) {
  return <Suspense fallback={<OpenPanelFeedback onClose={props.onClose} workspaceNavigation={props.workspaceNavigation} />}>
    <MaterialPanel {...props} />
  </Suspense>
}

export function ResearchAnalysisPanel(props: ResearchAnalysisPanelProps) {
  return <Suspense fallback={<OpenPanelFeedback analysis />}>
    <AnalysisPanel {...props} />
  </Suspense>
}
