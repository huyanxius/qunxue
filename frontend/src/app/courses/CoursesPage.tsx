import { createCourseEntry } from './CourseEntry'

/** Keep the course UI out of startup without moving its auth and invitation gates. */
export const CoursesPage = createCourseEntry(() => import('./CoursesPageView'), 'courses')
