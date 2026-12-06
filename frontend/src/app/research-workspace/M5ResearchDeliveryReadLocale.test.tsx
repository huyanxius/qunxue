import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { M5ResearchDeliveryController } from './M5ResearchDeliveryController'

const taskId = 'delivery-locale'
const theoryPlanId = 'approved-theory'
const documentId = 'saved-manuscript'
const revisionId = 'saved-manuscript-v3'
const version = 3
const taskPath = '/api/research-tasks/' + taskId
const documentPath = '/api/research-documents/' + documentId
const proposalPath = taskPath + '/research-document-proposals'
const detail = '服务端原文：请稍后重试'
const quote = '引文原文：读书所得，非一日之功。'
const document = {
  document_id: documentId, task_id: taskId, theory_plan_id: theoryPlanId, knowledge_release_id: 'fixture-release',
  revision_id: revisionId, version, title: '存档文稿', status: 'draft', actor: 'user', change_summary: '合成文稿 v3',
  created_at: '2026-01-01T00:00:00Z', restored_from_version: null, confirmed_at: null, research_analysis: null, sections: [],
  formatting: {
    template_id: 'chinese-social-science',
    csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date',
    locale: 'zh-CN',
  },
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([
  { locale: 'en-US', loading: 'Loading research delivery status…', failed: 'Could not load the research delivery status',
    guidance: 'Retry this check. Your manuscript stays open.', retry: 'Reload delivery status' },
  { locale: 'zh-CN', loading: '正在恢复 M5 研究交付…', failed: '研究交付状态暂时无法加载',
    guidance: '可以重新加载交付状态，文稿会保持打开。', retry: '重新加载' },
] satisfies Array<{ locale: AppLocale; loading: string; failed: string; guidance: string; retry: string }>)(
  'offers a localized read retry without rewriting the server detail ($locale)',
  async ({ locale, loading, failed, guidance, retry }) => {
    const writes: string[] = []
    let proposals = 0
    let unavailable!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { unavailable = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (request.method !== 'GET') {
        writes.push(request.method + ' ' + path)
        return new Response(null, { status: 405 })
      }
      if (path === proposalPath) {
        proposals += 1
        return proposals === 1 ? pending : Response.json({ task_id: taskId, items: [] })
      }
      if (path === taskPath + '/research-documents' || path === documentPath + '/versions') {
        return Response.json({ items: [document] })
      }
      if (path === documentPath + '/completion-gate') {
        return Response.json({ document_id: documentId, version, ready: false, pending_proposal_count: 0, blockers: [], checks: [] })
      }
      return new Response(null, { status: 404 })
    }))

    const onChanged = vi.fn()
    const scope = { account: 'signed-in-account', taskId, theoryPlanId, documentId, lineage: Symbol() }
    render(
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <QueryClientProvider client={new QueryClient()}>
          <blockquote>{quote}</blockquote>
          <M5ResearchDeliveryController scope={scope} displayed={{ revisionId, version }} receipt={null} conversationId={null}
            saveState="saved" onChanged={onChanged} />
        </QueryClientProvider>
      </AppLocaleContext.Provider>,
    )
    expect(screen.getByRole('status')).toHaveTextContent(loading)
    await act(async () => unavailable(Response.json({ error: { code: 'fixture_unavailable', message: detail } }, { status: 503 })))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(failed)).toBeVisible()
    expect(within(alert).getByText(guidance)).toBeVisible()
    expect(within(alert).getByText(detail)).toBeVisible()
    expect(screen.getByText(quote)).toBeVisible()
    expect(proposals).toBe(1)
    fireEvent.click(within(alert).getByRole('button', { name: retry }))
    expect(await screen.findByRole('complementary', { name: 'M5 研究交付审阅' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText(quote)).toBeVisible()
    expect(proposals).toBe(2)
    expect(writes).toEqual([])
    expect(onChanged).not.toHaveBeenCalled()
  },
)
