import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  readKnowledgeListScroll,
  saveKnowledgeListScroll,
} from '../modules/knowledge-explorer'
import {
  KnowledgeEntryRoute,
  KnowledgeExplorerRoute,
  KnowledgeGraphRoute,
} from './KnowledgeRoutes'
import { RailStateProvider } from './ui/PageShell'

vi.mock('@paper-design/shaders-react', () => ({
  GrainGradient: () => null,
  MeshGradient: () => null,
  NeuroNoise: () => null,
  PaperTexture: () => null,
  ShaderMount: () => null,
  Warp: () => null,
}))
vi.mock('./KnowledgeGraphIntegration', () => ({
  KnowledgeGraphIntegration: ({
    releaseId,
    onSelectKnowledge,
  }: {
    releaseId: string
    onSelectKnowledge: (knowledgeId: string) => void
  }) => (
    <section aria-label="集成知识图谱">
      <span>{releaseId}</span>
      <button type="button" onClick={() => onSelectKnowledge('D1:C002')}>
        图谱中打开条目二
      </button>
    </section>
  ),
}))


function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return new URL(input, 'http://localhost')
  if (input instanceof URL) return input
  return new URL(input.url)
}

function makeSummary(id: string, title: string) {
  return {
    category: '1. 古典社会学奠基',
    category_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
    content_version: 1,
    dimension: '本体论',
    dimension_id: 'D1',
    directory_path: [
      { node_id: 'D1', node_type: 'dimension', title: '本体论' },
      { node_id: 'D1:I. 古典社会学奠基', node_type: 'category', title: 'I. 古典社会学奠基' },
      {
        node_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
        node_type: 'category',
        title: '1. 古典社会学奠基',
      },
    ],
    eligibility: {
      browse_eligible: true,
      match_eligible: false,
      rag_eligible: false,
      review_record_ids: [],
      training_candidate_eligible: false,
    },
    knowledge_id: id,
    review_status: 'pending',
    title,
  }
}

function directoryPayload() {
  return {
    knowledge_release_id: 'release-a',
    nodes: [
      { entry_count: 2, node_id: 'D1', node_type: 'dimension', parent_node_id: null, title: '本体论' },
      { entry_count: 2, node_id: 'D1:I. 古典社会学奠基', node_type: 'category', parent_node_id: 'D1', title: 'I. 古典社会学奠基' },
      {
        entry_count: 2,
        node_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
        node_type: 'category',
        parent_node_id: 'D1:I. 古典社会学奠基',
        title: '1. 古典社会学奠基',
      },
      ...['D2', 'D3', 'D4', 'D5', 'D6', 'D7'].map((nodeId, index) => ({
        entry_count: 0,
        node_id: nodeId,
        node_type: 'dimension',
        parent_node_id: null,
        title: ['实践论', '方法论', '价值论', '认识论', '学派传统', '学科史'][index],
      })),
    ],
  }
}

function detailPayload(id = 'D1:C001', title = '概念') {
  return {
    ...makeSummary(id, title),
    aliases: ['概念别名'],
    content: '## 正文标题\n\n一段真实条目正文。',
    content_version: 2,
    knowledge_release_id: 'release-a',
    relations: [],
    sources: [],
    theory_profile: null,
  }
}

function LocationProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <div>
      <output data-testid="route-location">{`${location.pathname}${location.search}`}</output>
      <button type="button" onClick={() => navigate(-1)}>后退一步</button>
      <button type="button" onClick={() => navigate(1)}>前进一步</button>
    </div>
  )
}

function renderKnowledgeApp(initialEntries: string[]) {
  return render(
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
      <RailStateProvider>
        <LocationProbe />
        <Routes>
          <Route path="/origin" element={<div>来源页</div>} />
          <Route path="/knowledge" element={<KnowledgeExplorerRoute />} />
          <Route path="/knowledge/graph" element={<KnowledgeGraphRoute />} />
          <Route path="/knowledge/:knowledge_id" element={<KnowledgeEntryRoute />} />
        </Routes>
      </RailStateProvider>
    </MemoryRouter>,
  )
}

let mockScrollY = 0
let mockScrollHeight = 3000
let mockViewportHeight = 600
const mockScrollTo = vi.fn<(options?: ScrollToOptions) => void>()

beforeEach(() => {
  window.sessionStorage.clear()
  mockScrollY = 0
  mockScrollHeight = 3000
  mockViewportHeight = 600
  mockScrollTo.mockReset()
  vi.stubGlobal('scrollTo', mockScrollTo)
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => mockScrollY)
  vi.spyOn(window, 'innerHeight', 'get').mockImplementation(() => mockViewportHeight)
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => mockScrollHeight)
  vi.spyOn(document.body, 'scrollHeight', 'get').mockImplementation(() => mockScrollHeight)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('KnowledgeRoutes history hygiene and scroll round-trip', () => {
  it('replaces the history entry when resolving the default release on /knowledge so Back leaves cleanly', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/releases/current') {
        return json({
          content_hash: 'sha256:release-a',
          knowledge_release_id: 'release-a',
          level: 'preview',
        })
      }
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      return json({
        entries: [],
        knowledge_release_id: 'release-a',
        next_cursor: null,
        stable_order: [],
        total_count: 0,
      })
    }))

    renderKnowledgeApp(['/origin', '/knowledge'])

    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge?knowledge_release_id=release-a',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: '后退一步' }))

    expect(await screen.findByText('来源页')).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/origin')
  })

  it('replaces the history entry when resolving a deep detail link without releaseId so Back leaves cleanly', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/releases/current') {
        return json({
          content_hash: 'sha256:release-a',
          knowledge_release_id: 'release-a',
          level: 'preview',
        })
      }
      return json(detailPayload())
    }))

    renderKnowledgeApp(['/origin', '/knowledge/D1%3AC001'])

    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge/D1%3AC001?knowledge_release_id=release-a',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: '后退一步' }))

    expect(await screen.findByText('来源页')).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/origin')
  })

  it('uses replace when loadMore updates loaded_pages so Back returns in one step', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      if (url.pathname === '/api/knowledge/entries') {
        const cursor = url.searchParams.get('cursor')
        if (cursor === 'cursor-2') {
          return json({
            entries: [makeSummary('D1:C002', '条目二')],
            knowledge_release_id: 'release-a',
            next_cursor: null,
            stable_order: ['D1:C002'],
            total_count: 2,
          })
        }
        return json({
          entries: [makeSummary('D1:C001', '条目一')],
          knowledge_release_id: 'release-a',
          next_cursor: 'cursor-2',
          stable_order: ['D1:C001'],
          total_count: 2,
        })
      }
      return json(detailPayload())
    }))

    renderKnowledgeApp([
      '/origin',
      '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5',
    ])

    fireEvent.click(await screen.findByRole('button', { name: '继续加载 1 条未显示' }))

    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: '后退一步' }))

    expect(await screen.findByText('来源页')).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/origin')
  })

  it('flushes scroll before opening detail and restores filters, loaded_pages, and scroll on return button', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      if (url.pathname === '/api/knowledge/entries') {
        const cursor = url.searchParams.get('cursor')
        if (cursor === 'cursor-2') {
          return json({
            entries: [makeSummary('D1:C002', '条目二')],
            knowledge_release_id: 'release-a',
            next_cursor: null,
            stable_order: ['D1:C002'],
            total_count: 2,
          })
        }
        return json({
          entries: [makeSummary('D1:C001', '条目一')],
          knowledge_release_id: 'release-a',
          next_cursor: 'cursor-2',
          stable_order: ['D1:C001'],
          total_count: 2,
        })
      }
      return json(detailPayload('D1:C002', '条目二'))
    }))

    renderKnowledgeApp([
      '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5',
    ])

    fireEvent.click(await screen.findByRole('button', { name: '继续加载 1 条未显示' }))
    expect(await screen.findByRole('button', { name: '打开 条目二' })).toBeVisible()
    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
      )
    })

    mockScrollY = 720
    fireEvent.click(screen.getByRole('button', { name: '打开 条目二' }))
    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    expect(readKnowledgeListScroll({ releaseId: 'release-a', query: '概念' })).toBe(720)

    mockScrollY = 0
    mockScrollTo.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '返回知识库' }))

    expect(await screen.findByRole('button', { name: '打开 条目二' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
    )

    await waitFor(() => {
      expect(mockScrollTo).toHaveBeenCalledWith({ top: 720, behavior: 'auto' })
    })
  })

  it('does not restore saved scroll on PUSH filter navigation, only on POP or explicit return', async () => {
    saveKnowledgeListScroll({ releaseId: 'release-a', query: '理论' }, 640)

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      return json({
        entries: [makeSummary('D1:C001', '理论条目')],
        knowledge_release_id: 'release-a',
        next_cursor: null,
        stable_order: ['D1:C001'],
        total_count: 1,
      })
    }))

    renderKnowledgeApp(['/knowledge?knowledge_release_id=release-a'])

    expect(await screen.findByRole('heading', { name: '本体论' })).toBeVisible()

    const searchInput = screen.getByRole('searchbox', { name: '搜索理论、概念或方法' })
    fireEvent.change(searchInput, { target: { value: '理论' } })
    fireEvent.submit(screen.getByRole('form', { name: '搜索知识库' }))

    expect(await screen.findByRole('button', { name: '打开 理论条目' })).toBeVisible()
    await new Promise<number>((resolve) => {
      window.requestAnimationFrame(resolve)
    })
    expect(mockScrollTo).not.toHaveBeenCalled()
  })

  it('restores scroll when navigating A -> filter B -> browser Back to A without unmounting list', async () => {
    saveKnowledgeListScroll({ releaseId: 'release-a', query: '概念' }, 540)

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      const query = url.searchParams.get('query')
      return json({
        entries: [makeSummary('D1:C001', query === '理论' ? '理论条目' : '概念条目')],
        knowledge_release_id: 'release-a',
        next_cursor: null,
        stable_order: ['D1:C001'],
        total_count: 1,
      })
    }))

    renderKnowledgeApp(['/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5'])

    expect(await screen.findByRole('button', { name: '打开 概念条目' })).toBeVisible()
    await waitFor(() => {
      expect(mockScrollTo).toHaveBeenCalledTimes(1)
      expect(mockScrollTo).toHaveBeenLastCalledWith({ top: 540, behavior: 'auto' })
    })

    const searchInput = screen.getByRole('searchbox', { name: '搜索理论、概念或方法' })
    fireEvent.change(searchInput, { target: { value: '理论' } })
    fireEvent.submit(screen.getByRole('form', { name: '搜索知识库' }))
    expect(await screen.findByRole('button', { name: '打开 理论条目' })).toBeVisible()

    mockScrollTo.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '后退一步' }))

    expect(await screen.findByRole('button', { name: '打开 概念条目' })).toBeVisible()
    await waitFor(() => {
      expect(mockScrollTo).toHaveBeenCalledWith({ top: 540, behavior: 'auto' })
    })
  })

  it('preserves list context and restores scroll when opening integrated graph -> detail -> returning to library', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.pathname === '/api/knowledge/directory') {
        return json(directoryPayload())
      }
      if (url.pathname === '/api/knowledge/entries') {
        const cursor = url.searchParams.get('cursor')
        if (cursor === 'cursor-2') {
          return json({
            entries: [makeSummary('D1:C002', '条目二')],
            knowledge_release_id: 'release-a',
            next_cursor: null,
            stable_order: ['D1:C002'],
            total_count: 2,
          })
        }
        return json({
          entries: [makeSummary('D1:C001', '条目一')],
          knowledge_release_id: 'release-a',
          next_cursor: 'cursor-2',
          stable_order: ['D1:C001'],
          total_count: 2,
        })
      }
      return json(detailPayload('D1:C002', '条目二'))
    }))

    renderKnowledgeApp(['/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5'])

    fireEvent.click(await screen.findByRole('button', { name: '继续加载 1 条未显示' }))
    expect(await screen.findByRole('button', { name: '打开 条目二' })).toBeVisible()
    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
      )
    })

    mockScrollY = 680
    fireEvent.click(screen.getByRole('button', { name: '打开知识图谱' }))
    expect(readKnowledgeListScroll({ releaseId: 'release-a', query: '概念' })).toBe(680)

    fireEvent.click(await screen.findByRole('button', { name: '图谱中打开条目二' }))
    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/knowledge/D1%3AC002?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
    )

    mockScrollY = 0
    mockScrollTo.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '返回知识库' }))

    expect(await screen.findByRole('button', { name: '打开 条目二' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&loaded_pages=2',
    )
    await waitFor(() => {
      expect(mockScrollTo).toHaveBeenCalledWith({ top: 680, behavior: 'auto' })
    })
  })
})
