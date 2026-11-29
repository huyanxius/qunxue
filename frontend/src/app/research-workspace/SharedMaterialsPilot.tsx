import { ResearchMaterialsPanel, type ResearchMaterialsPanelProps } from '../../modules/research-materials'
import * as sharedUi from '../../ui'
import '../../ui/materials-pilot.css'

/** The materials sample opts into shared controls; other panel consumers keep their existing UI. */
export default function SharedMaterialsPilot(props: Omit<ResearchMaterialsPanelProps, 'sharedUi'>) {
  return <ResearchMaterialsPanel {...props} sharedUi={sharedUi} />
}
