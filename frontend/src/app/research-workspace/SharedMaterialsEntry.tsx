import { lazy, type ComponentProps } from 'react'
import { useAppLocale } from '../../i18n/appLocale'
import { ErrorState } from '../../ui/FeedbackStates'
import type SharedMaterialsPilot from './SharedMaterialsPilot'

function UnavailableResearchMaterials({ workspaceNavigation }: ComponentProps<typeof SharedMaterialsPilot>) {
  const { text } = useAppLocale()
  return (
    <>
      {workspaceNavigation}
      <div style={{ paddingInline: 'var(--qx-space-4)' }}>
        <ErrorState
          title={text('材料工作区暂时打不开', 'Couldn’t open the materials workspace')}
          detail={text('可以重新加载当前页面，或先使用其他研究工具。', 'Reload this page or use another research tool.')}
          retryLabel={text('重新加载页面', 'Reload page')}
          onRetry={() => window.location.reload()}
          focusRetry
        />
      </div>
    </>
  )
}

// A failed import can be cached in this tab, so the recovery action reloads the
// page. Render errors in the loaded panel still use the existing route boundary.
export const SharedMaterialsEntry = lazy(() => import('./SharedMaterialsPilot').then(
  (entry) => entry,
  () => ({ default: UnavailableResearchMaterials }),
))
