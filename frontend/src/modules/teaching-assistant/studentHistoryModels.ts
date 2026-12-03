import type { TeachingActivity } from './teachingApi'

// Keep the public projection independent while checking every service state at compile time.
const studentHistoryStateLabels = {
  draft: '已保存',
  running: '生成中',
  ready: '可继续',
  reviewed: '已复核',
  published: '已发布',
  failed: '生成失败',
} satisfies Record<TeachingActivity['state'], string>

// Only the fields used by the student's history and revision links are cached.
export type StudentHistoryRecord = {
  id: string
  kind: 'learning_check' | 'assignment_review'
  state: keyof typeof studentHistoryStateLabels
  title: string
  objectives: string
  sharedWithTeacher: boolean
  sourceActivityId: string | null
}

export function isSubmittedAssignment(record: StudentHistoryRecord): boolean {
  return record.kind === 'assignment_review' && record.sharedWithTeacher
}

export function studentHistoryStateLabel(record: StudentHistoryRecord): string {
  // Draft is the review's workflow state; sharing separately confirms submission.
  return record.state === 'draft' && isSubmittedAssignment(record)
    ? '已提交'
    : studentHistoryStateLabels[record.state]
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
