import { createCourseEntry } from './CourseEntry'
import '../../modules/knowledge-explorer/knowledge-ui.css'
import '../../modules/knowledge-explorer/knowledge-library.css'

export const CourseKnowledgePage = createCourseEntry(() => import('./CourseKnowledgePageView'), 'knowledge')
