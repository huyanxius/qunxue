import { afterEach, describe, expect, it, vi } from 'vitest'

import * as course from './index'
import * as teaching from './teachingApi'

afterEach(() => vi.unstubAllGlobals())

describe('course overview boundary', () => {
  it('keeps the full submission inside teaching and leaves the student history projection intact', async () => {
    const assignment = {
      id: 'a', course_id: 'c', kind: 'assignment_review', state: 'ready', shared_with_teacher: true,
      input: { title: '作业', submission_text: '提交原文' }, result: { teacher_feedback: '教师评语' },
    }
    const fetch = vi.fn(async () => Response.json({ items: [assignment] }))
    vi.stubGlobal('fetch', fetch)

    expect(await course.listTeachingActivities('c')).toStrictEqual([{ kind: 'assignment_review', state: 'ready' }])
    expect(await teaching.listTeachingActivities('c')).toStrictEqual([assignment])
    expect(await teaching.listStudentActivityHistory('c', new AbortController().signal)).toStrictEqual([{
      id: 'a', kind: 'assignment_review', state: 'ready', title: '作业', objectives: '',
      sharedWithTeacher: true, sourceActivityId: null,
    }])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(course).not.toHaveProperty('getTeachingActivity')
    expect(course).not.toHaveProperty('publishTeachingActivity')
  })

  it('preserves the rubric and version when a course template changes objectives', async () => {
    const settings = {
      course_id: 'c', version: 7, objectives: '旧目标', rubric: [{ id: 'r', title: '方法', max_score: 10 }],
    }
    const requests: Request[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      requests.push(request)
      return Response.json(request.method === 'GET' ? settings : { ...settings, objectives: '新目标', version: 8 })
    })
    const { version, rubric } = await course.getTeachingSettings('c')
    const updated = await course.updateTeachingSettings('c', { version, rubric, objectives: '新目标' }, 'install-1')
    expect(updated).toStrictEqual({ ...settings, objectives: '新目标', version: 8 })
    expect(requests).toHaveLength(2)
    expect(requests[1].headers.get('Idempotency-Key')).toBe('install-1')
    expect(await requests[1].json()).toStrictEqual({ version: 7, rubric: settings.rubric, objectives: '新目标' })
  })
})
