import { lazy, type ComponentProps, type PropsWithChildren } from 'react'

import { ErrorState } from '../../ui/FeedbackStates'
import { RecoveryBoundary, SectionImportFailure } from '../../ui/RecoveryBoundary'

const toolsUnavailable = () => ({
  default: () => <SectionImportFailure title={['课堂工具暂时无法加载', 'Couldn’t load classroom tools']} />,
})

const TeacherPanel = lazy(() =>
  import('./teacher').then(({ TeacherTeachingPanel }) => ({ default: TeacherTeachingPanel }), toolsUnavailable),
)
const StudentPanel = lazy(() =>
  import('./student').then(({ StudentLearningPanel }) => ({ default: StudentLearningPanel }), toolsUnavailable),
)

function ClassroomPanelBoundary({ children }: PropsWithChildren) {
  return (
    <RecoveryBoundary renderFallback={() => (
      <ErrorState
        title="课堂工具暂时无法加载"
        detail="课程概览和资料仍可查看。请刷新浏览器后重试。"
      />
    )}>
      {children}
    </RecoveryBoundary>
  )
}

// Keep ordinary component exports: the course shell already wraps these in
// React.lazy and owns the loading UI for both import stages.
export function TeacherTeachingPanel(props: ComponentProps<typeof TeacherPanel>) {
  return <ClassroomPanelBoundary><TeacherPanel {...props} /></ClassroomPanelBoundary>
}

export function StudentLearningPanel(props: ComponentProps<typeof StudentPanel>) {
  return <ClassroomPanelBoundary><StudentPanel {...props} /></ClassroomPanelBoundary>
}
