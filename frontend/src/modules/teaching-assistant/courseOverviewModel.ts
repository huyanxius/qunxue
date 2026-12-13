// A course template and the teacher's form edit the same versioned settings.
// Field names are kept stable for callers that post the rubric back unchanged.
export type RubricDimension = { id: string; title: string; max_score: number }
export type TeachingSettingsDraft = {
  version: number
  objectives: string
  rubric: RubricDimension[]
}
export type TeachingSettings = TeachingSettingsDraft & { course_id: string }

// CourseHome counts assignments and incomplete exercises. Its private query
// does not need the activity identifier, author, answers, feedback or sources.
export type CourseOverviewActivity = {
  kind: 'lesson_plan' | 'assignment_review' | 'learning_check'
  state: 'draft' | 'running' | 'ready' | 'reviewed' | 'published' | 'failed'
  result?: { stage?: 'diagnostic' | 'practice' | 'feedback' | 'complete' } | null
}

export function toCourseOverviewActivity({ kind, state, result }: CourseOverviewActivity): CourseOverviewActivity {
  if (kind === 'learning_check' && result?.stage) {
    return { kind, state, result: { stage: result.stage } }
  }
  return { kind, state }
}
