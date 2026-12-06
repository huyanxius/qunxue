import type { AppLocale } from '../../../i18n/appLocale'

const zh = {
  title: '课程教学要求',
  defaultObjectives: '默认教学目标',
  rubric: {
    legend: '评价标准（3—5项）',
    dimension: (ordinal: number) => `维度 ${ordinal}`,
    maxScore: '满分',
    remove: '移除',
    add: '添加维度',
  },
  save: '保存课程要求',
  saved: '课程要求已保存。',
  readProblem: (detail: string) => detail,
  saveProblem: (detail: string) => detail,
}

export type TeacherSettingsRubricCopy = typeof zh.rubric

export const teacherSettingsCopy = {
  'zh-CN': zh,
  'en-US': {
    title: 'Course requirements',
    defaultObjectives: 'Default learning objectives',
    rubric: {
      legend: 'Assessment criteria (3–5 items)',
      dimension: (ordinal) => `Criterion ${ordinal}`,
      maxScore: 'Maximum score',
      remove: 'Remove',
      add: 'Add criterion',
    },
    save: 'Save course requirements',
    saved: 'Course requirements saved.',
    readProblem: (detail) => `Could not load course requirements: ${detail}`,
    saveProblem: (detail) => `Could not save course requirements: ${detail}`,
  },
} satisfies Record<AppLocale, typeof zh>
