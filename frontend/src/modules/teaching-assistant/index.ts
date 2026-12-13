// The course shell reads counts. Full activities and mutations stay inside
// the teaching workspace; the template installer also needs settings access.
export {
  getTeachingSettings, updateTeachingSettings,
  listCourseOverviewActivities as listTeachingActivities,
} from './teachingApi'
export { TeacherTeachingPanel, StudentLearningPanel } from './classroomPanels'
