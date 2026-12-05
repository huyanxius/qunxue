import type { TeachingActivity } from './teachingApi'

import type { StudentLearningCopy } from './studentLearningCopy'

// Only the fields used by the student's history and revision links are cached.
export type StudentHistoryRecord = {
  id: string
  kind: 'learning_check' | 'assignment_review'
  state: keyof StudentLearningCopy['history']['states']
  title: string
  objectives: string
  sharedWithTeacher: boolean
  sourceActivityId: string | null
}

export function isSubmittedAssignment(record: StudentHistoryRecord): boolean {
  return record.kind === 'assignment_review' && record.sharedWithTeacher
}

export function studentHistoryStateLabel(record: StudentHistoryRecord, copy: StudentLearningCopy['history']): string {
  // Draft is the review's workflow state; sharing separately confirms submission.
  return record.state === 'draft' && isSubmittedAssignment(record)
    ? copy.submitted
    : copy.states[record.state]
}

export function toStudentHistoryRecord(activity: TeachingActivity): StudentHistoryRecord | null {
  if (activity.kind !== 'learning_check' && activity.kind !== 'assignment_review') return null
  return {
    id: activity.id,
    kind: activity.kind,
    state: activity.state,
    title: activity.input.title ?? '',
    objectives: activity.input.objectives ?? '',
    sharedWithTeacher: activity.shared_with_teacher,
    sourceActivityId: activity.source_activity_id ?? null,
  }
}
