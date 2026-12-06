import type { AppLocale } from '../../../i18n/appLocale'
import type { TeachingActivity } from '../teachingApi'

type TeacherAssignmentCopy = {
  tab: string
  queue: string
  search: string
  searchHint: string
  table: string
  headings: readonly [title: string, state: string, updated: string, action: string]
  untitled: string
  studentSubmission: string
  teacherUpload: string
  open: string
  empty: string
  noMatch: string
  states: Record<TeachingActivity['state'], string>
  activity: string
  assignment: string
  revision: string
  previous: string
  running: string
  stop: string
  stopped: string
  start: string
  retry: string
  requirements: string
  courseRubric: { reading: string; failed: (detail: string) => string; retry: string; custom: string }
  saveCriteria: string
  savedCriteria: string
  readingTabs: string
  original: string
  review: string
  suggestedScore: string
  judgeScore: string
  confirmedScore: string
  scoreName: (dimension: string | undefined) => string
  citation: (quote: string) => string
  assessment: string
  feedback: string
  save: string
  markReviewed: string
  publish: string
  exportWord: string
  saved: string
  reviewed: string
  problem: (detail: string) => string
}

export const teacherAssignmentCopy = {
  'zh-CN': {
    tab: '作业管理',
    queue: '作业处理队列',
    search: '搜索教学记录',
    searchHint: '搜索主题或学习目标',
    table: '教学记录列表',
    headings: ['名称', '状态', '更新日期', '操作'],
    untitled: '未命名记录',
    studentSubmission: '学生提交',
    teacherUpload: '教师上传',
    open: '查看作业',
    empty: '还没有作业。可上传一份作业，或等待学生在课程中提交。',
    noMatch: '没有找到匹配记录。',
    states: { draft: '草稿', running: '执行中', ready: '待复核', reviewed: '已复核', published: '已发布', failed: '执行失败' },
    activity: '当前教学活动',
    assignment: '作业批改',
    revision: '修订自记录',
    previous: '查看上一版',
    running: '助手正在执行，刷新后可继续查看。',
    stop: '停止生成',
    stopped: '已请求停止，等待执行器保存终态。',
    start: '开始生成',
    retry: '重试生成',
    requirements: '本次作业要求',
    courseRubric: {
      reading: '正在读取课程评价标准，可以先填写作业要求。',
      failed: (detail) => `课程评价标准未能读取：${detail}`,
      retry: '重新读取课程评价标准',
      custom: '自定义本次评价标准',
    },
    saveCriteria: '保存本次评价标准',
    savedCriteria: '本次评价标准已保存。',
    readingTabs: '作业阅读切换',
    original: '作业原文',
    review: '反馈复核',
    suggestedScore: '建议分',
    judgeScore: '需要教师判断',
    confirmedScore: '教师确认分',
    scoreName: (dimension) => `${dimension}教师确认分`,
    citation: (quote) => `“${quote}” · 查看原文`,
    assessment: '教师评价',
    feedback: '给学生的正式反馈',
    save: '保存反馈',
    markReviewed: '标记复核完成',
    publish: '发布反馈',
    exportWord: '下载反馈 Word',
    saved: '教师反馈已保存。',
    reviewed: '复核已完成，可发布给学生。',
    problem: (detail) => detail,
  },
  'en-US': {
    tab: 'Assignments',
    queue: 'Assignment queue',
    search: 'Search assignments',
    searchHint: 'Search by topic or objective',
    table: 'Assignments',
    headings: ['Name', 'Status', 'Updated', 'Actions'],
    untitled: 'Untitled assignment',
    studentSubmission: 'Student submission',
    teacherUpload: 'Teacher upload',
    open: 'Open assignment',
    empty: 'No assignments yet. Upload one or wait for a student to submit.',
    noMatch: 'No matching assignments.',
    states: { draft: 'Draft', running: 'In progress', ready: 'Ready for review', reviewed: 'Reviewed', published: 'Published', failed: 'Generation failed' },
    activity: 'Current assignment',
    assignment: 'Assignment review',
    revision: 'Revised from',
    previous: 'Open previous version',
    running: 'Generating. You can refresh and return to this assignment.',
    stop: 'Stop generation',
    stopped: 'Stop requested. Waiting for the final status.',
    start: 'Start generation',
    retry: 'Retry generation',
    requirements: 'Assignment requirements',
    courseRubric: {
      reading: 'Loading the course criteria. You can enter the assignment requirements now.',
      failed: (detail) => `Could not load the course criteria: ${detail}`,
      retry: 'Retry course criteria',
      custom: 'Use custom criteria',
    },
    saveCriteria: 'Save criteria',
    savedCriteria: 'Assignment criteria saved.',
    readingTabs: 'Assignment views',
    original: 'Original',
    review: 'Review',
    suggestedScore: 'Suggested score',
    judgeScore: 'Teacher to decide',
    confirmedScore: 'Confirmed score',
    scoreName: (dimension) => dimension ? `${dimension}: confirmed score` : 'Confirmed score',
    citation: (quote) => `“${quote}” · Open original`,
    assessment: 'Assessment',
    feedback: 'Feedback for the student',
    save: 'Save feedback',
    markReviewed: 'Mark reviewed',
    publish: 'Publish feedback',
    exportWord: 'Download feedback (Word)',
    saved: 'Feedback saved.',
    reviewed: 'Review complete. You can publish feedback now.',
    problem: (detail) => `There was a problem with this assignment: ${detail}`,
  },
} satisfies Record<AppLocale, TeacherAssignmentCopy>
