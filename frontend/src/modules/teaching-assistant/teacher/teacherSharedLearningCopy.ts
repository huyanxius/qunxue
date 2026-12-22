import type { AppLocale } from '../../../i18n/appLocale'
import type { TeachingActivity } from '../teachingApi'

type TeacherSharedLearningCopy = {
  tab: string
  library: {
    eyebrow: string
    title: string
    search: string
    searchHint: string
    table: string
    headings: readonly [name: string, status: string, updated: string, action: string]
    unnamed: string
    sharedByStudent: string
    open: string
    reading: string
    unavailable: string
    noMatch: string
    empty: string
  }
  states: Record<TeachingActivity['state'], string>
  detail: {
    activityName: string
    defaultTitle: string
    revision: string
    previous: string
    running: string
    stop: string
    stopped: string
    sharingBoundary: string
    objectivePrefix: string
    evidencePrefix: string
  }
}

export const teacherSharedLearningCopy = {
  'zh-CN': {
    tab: '学生分享',
    library: {
      eyebrow: '学生主动分享',
      title: '学习记录',
      search: '搜索教学记录',
      searchHint: '搜索主题或学习目标',
      table: '教学记录列表',
      headings: ['名称', '状态', '更新日期', '操作'],
      unnamed: '未命名记录',
      sharedByStudent: '学生授权查看',
      open: '查看记录',
      reading: '正在读取教学记录…',
      unavailable: '教学记录未能读取。',
      noMatch: '没有找到匹配记录。',
      empty: '学生主动分享学习记录后，会出现在这里。',
    },
    states: { draft: '草稿', running: '执行中', ready: '待复核', reviewed: '已复核', published: '已发布', failed: '执行失败' },
    detail: {
      activityName: '当前教学活动',
      defaultTitle: '学生分享的学习记录',
      revision: '修订自记录',
      previous: '查看上一版',
      running: '助手正在执行，刷新后可继续查看。',
      stop: '停止生成',
      stopped: '已请求停止，等待执行器保存终态。',
      sharingBoundary: '学生仅分享本次学习记录。',
      objectivePrefix: '目标：',
      evidencePrefix: ' · 依据：',
    },
  },
  'en-US': {
    tab: 'Shared learning',
    library: {
      eyebrow: 'Shared by students',
      title: 'Learning records',
      search: 'Search records',
      searchHint: 'Search by topic or objective',
      table: 'Shared learning records',
      headings: ['Name', 'Status', 'Updated', 'Actions'],
      unnamed: 'Untitled record',
      sharedByStudent: 'Shared by student',
      open: 'View record',
      reading: 'Loading shared learning records…',
      unavailable: 'Could not load shared learning records.',
      noMatch: 'No matching records.',
      empty: 'Learning records appear here when students share them.',
    },
    states: { draft: 'Draft', running: 'In progress', ready: 'Ready', reviewed: 'Reviewed', published: 'Published', failed: 'Generation failed' },
    detail: {
      activityName: 'Shared learning record',
      defaultTitle: 'Learning record shared by a student',
      revision: 'Revised from',
      previous: 'Open previous version',
      running: 'Generating. You can refresh and return to this record.',
      stop: 'Stop generation',
      stopped: 'Stop requested. Waiting for the final status.',
      sharingBoundary: 'The student shared only this learning record.',
      objectivePrefix: 'Objective: ',
      evidencePrefix: ' · Evidence: ',
    },
  },
} satisfies Record<AppLocale, TeacherSharedLearningCopy>
