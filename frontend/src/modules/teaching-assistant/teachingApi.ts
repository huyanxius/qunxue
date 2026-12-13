import { apiClient } from '../../api/client'
import * as api from '../../api/generated'
import {
  toCourseOverviewActivity, type CourseOverviewActivity, type TeachingSettings, type TeachingSettingsDraft,
} from './courseOverviewModel'
import { toStudentHistoryRecord, type StudentHistoryRecord } from './studentHistoryModels'

export type { TeachingSettings, RubricDimension } from './courseOverviewModel'
export type TeachingActivity = api.TeachingActivity
export type TeachingInput = api.TeachingInput
export type TeachingSource = api.TeachingSource
export type TeachingScore = api.TeachingScore
export type LearningSummary = api.LearningSummary

function unwrap<T>(result: { data?: T; error?: unknown }): T {
  if (result.error || result.data === undefined) {
    const error = result.error as { error?: { message?: string } } | undefined
    throw new Error(error?.error?.message ?? '教学记录暂时无法读取，请重试。')
  }
  return result.data
}
const headers = (key?: string) => ({ 'Idempotency-Key': key ?? crypto.randomUUID() })
export async function getTeachingSettings(courseId: string, signal?: AbortSignal): Promise<TeachingSettings> {
  signal?.throwIfAborted()
  const result = await api.getTeachingSettings({ client: apiClient, path: { kb_id: courseId }, signal })
  signal?.throwIfAborted()
  return unwrap(result)
}
export async function updateTeachingSettings(
  courseId: string, body: TeachingSettingsDraft, key?: string,
): Promise<TeachingSettings> {
  return unwrap(await api.updateTeachingSettings({ client: apiClient, path: { kb_id: courseId }, body, headers: headers(key) }))
}
export async function listTeachingActivities(courseId: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const result = await api.listTeachingActivities({ client: apiClient, path: { kb_id: courseId }, signal })
  signal?.throwIfAborted()
  return unwrap(result).items
}
export async function listCourseOverviewActivities(
  courseId: string, signal?: AbortSignal,
): Promise<CourseOverviewActivity[]> {
  const items = await listTeachingActivities(courseId, signal)
  signal?.throwIfAborted()
  return items.map(toCourseOverviewActivity)
}
export async function listStudentActivityHistory(courseId: string, signal: AbortSignal): Promise<StudentHistoryRecord[]> {
  const items = await listTeachingActivities(courseId, signal)
  return items.flatMap((activity) => {
    const record = toStudentHistoryRecord(activity)
    return record ? [record] : []
  })
}
export async function createTeachingActivity(courseId: string, body: api.CreateTeachingActivity, key?: string) {
  return unwrap(await api.createTeachingActivity({ client: apiClient, path: { kb_id: courseId }, body, headers: headers(key) }))
}
export async function getTeachingActivity(id: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const result = await api.getTeachingActivity({ client: apiClient, path: { activity_id: id }, signal })
  signal?.throwIfAborted()
  return unwrap(result)
}
export async function updateTeachingActivity(id: string, body: api.UpdateTeachingActivity, key?: string) {
  return unwrap(await api.updateTeachingActivity({ client: apiClient, path: { activity_id: id }, body, headers: headers(key) }))
}
export async function getTeachingSource(id: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const result = await api.getTeachingSource({ client: apiClient, path: { activity_id: id }, signal })
  signal?.throwIfAborted()
  return unwrap(result)
}
export async function runTeachingActivity(id: string, body: api.TeachingVersion, key?: string) {
  return unwrap(await api.runTeachingActivity({ client: apiClient, path: { activity_id: id }, body, headers: headers(key) }))
}
export async function publishTeachingActivity(id: string, body: api.TeachingVersion, key?: string) {
  return unwrap(await api.publishTeachingActivity({ client: apiClient, path: { activity_id: id }, body, headers: headers(key) }))
}
export async function getLearningSummary(courseId: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const result = await api.getLearningSummary({ client: apiClient, path: { kb_id: courseId }, signal })
  signal?.throwIfAborted()
  return unwrap(result)
}
