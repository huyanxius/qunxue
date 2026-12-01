import type { ResearchDiscussion, ResearchCanvasStreamingTurn } from '../../modules/research-workspace'
import {
  ChartBarIcon,
  ArchiveBoxIcon,
  FileTextIcon,
  FolderOpenIcon,
  MapTrifoldIcon,
  ScalesIcon,
  WrenchIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import {
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { readResearchTaskNavigationViaApi } from '../../api/researchWorkspace'
import { getAgentConversation, type AgentConversation } from '../../modules/research-agent'
import { ResearchArchivePanel } from '../../modules/research-exchange'
import { ResearchAnalysisPanel, ResearchMaterialsPanel } from '../../modules/research-materials'
import { MethodPlanWorkspace } from '../../modules/research-method'
import { useResearchTask, type ResearchTask } from '../../modules/socio-match-workspace'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { ResearchAgentConversationPage } from '../agent/ResearchAgentConversationPage'
import { PageContent, PageShell } from '../ui/PageShell'
import { ErrorState, LoadingState } from '../../ui/FeedbackStates'
import { ResearchDocumentCenter } from './ResearchDocumentCenter'
import type { ResearchDocumentWorkspaceContext } from './ResearchDocumentWorkbench'
import {
  readResearchWorkspaceResumePath,
  rememberResearchWorkspaceResumePath,
  researchWorkspaceDestination,
  researchWorkspaceToolFromProject,
  type ResearchWorkspacePosition,
  type ResearchWorkspaceTool,
} from './researchProjectWorkspaceModel'
import './research-project-workspace.css'

const SharedMaterialsPilot = lazy(() => import('./SharedMaterialsPilot'))

const MIN_AGENT_WIDTH = 320
const MAX_AGENT_WIDTH = 680
const DEFAULT_AGENT_WIDTH = 430

const tools: ReadonlyArray<{
  id: ResearchWorkspaceTool
  label: string
  icon: typeof MapTrifoldIcon
}> = [
  { id: 'map', label: '地图', icon: MapTrifoldIcon },
  { id: 'materials', label: '材料', icon: FolderOpenIcon },
  { id: 'analysis', label: '分析', icon: ChartBarIcon },
  { id: 'theory', label: '理论', icon: ScalesIcon },
  { id: 'method', label: '方法', icon: WrenchIcon },
  { id: 'writing', label: '文稿', icon: FileTextIcon },
  { id: 'archive', label: '归档', icon: ArchiveBoxIcon },
]

const toolIds = new Set(tools.map((tool) => tool.id))

type ResearchProjectWorkspacePageProps = {
  readonly userId?: string | null
}

function clampAgentWidth(value: number) {
  return Math.round(Math.min(MAX_AGENT_WIDTH, Math.max(MIN_AGENT_WIDTH, value)))
}

function readAgentWidth(taskId: string) {
  try {
    const stored = Number(window.localStorage.getItem(`qunxue.research-workspace.agent-width.v1:${taskId}`))
    return Number.isFinite(stored) && stored > 0 ? clampAgentWidth(stored) : DEFAULT_AGENT_WIDTH
  } catch {
    return DEFAULT_AGENT_WIDTH
  }
}

function projectTitle(task: ResearchTask, navigation: Awaited<ReturnType<typeof readResearchTaskNavigationViaApi>>) {
  return task.projectTitle?.trim()
    || navigation.phenomenon_summary?.phenomenon?.trim()
    || '未命名研究'
}

export function ResearchProjectWorkspacePage({ userId = null }: ResearchProjectWorkspacePageProps) {
  const { task_id: taskId = '', tool: toolParam } = useParams<{ task_id: string; tool?: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedConversationId = searchParams.get('conversation_id')
  const task = useResearchTask(taskId)
  const navigation = useQuery({
    queryKey: usePrivateQueryKey('research-project-navigation', taskId),
    queryFn: ({ signal }) => readResearchTaskNavigationViaApi(taskId, signal),
    enabled: Boolean(taskId),
    refetchOnWindowFocus: false,
    retry: false,
  })
  const [startedConversation, setStartedConversation] = useState<{ conversation_id: string; task_id: string | null } | null>(null)
  const knownConversationId = startedConversation?.task_id === taskId ? startedConversation.conversation_id : null
  const conversationQuery = useQuery({
    queryKey: usePrivateQueryKey('research-project-conversation', taskId, requestedConversationId),
    queryFn: ({ signal }) => getAgentConversation(requestedConversationId!, signal),
    enabled: Boolean(requestedConversationId && requestedConversationId !== knownConversationId),
    refetchOnWindowFocus: false,
    retry: false,
  })
  const syncConversationIdentity = useCallback((identity: { conversation_id: string; task_id: string | null }) => {
    if (identity.task_id !== taskId) return
    setStartedConversation(identity)
    setSearchParams((current) => {
      if (current.get('conversation_id') === identity.conversation_id) return current
      const next = new URLSearchParams(current)
      next.set('conversation_id', identity.conversation_id)
      return next
    }, { replace: true })
  }, [setSearchParams, taskId])
  const [agentConversation, setAgentConversation] = useState<AgentConversation | null>(null)
  const syncConversation = useCallback((conversation: AgentConversation) => {
    setAgentConversation(conversation)
    syncConversationIdentity({ conversation_id: conversation.conversation_id, task_id: conversation.task_id ?? null })
  }, [syncConversationIdentity])
  const preserveConversation = useCallback((path: string) => {
    const conversationId = requestedConversationId ?? knownConversationId
    if (!conversationId) return path
    const target = new URL(path, window.location.origin)
    target.searchParams.set('conversation_id', conversationId)
    return `${target.pathname}${target.search}${target.hash}`
  }, [knownConversationId, requestedConversationId])
  const [discussion, setDiscussion] = useState<ResearchDiscussion | null>(null)
  const [citationRequest, setCitationRequest] = useState<{ id: string; key: number } | null>(null)
  const [streamingTurn, setStreamingTurn] = useState<ResearchCanvasStreamingTurn | null>(null)
  useEffect(() => { setDiscussion(null); setCitationRequest(null) }, [taskId, toolParam])
  const discuss = (next: ResearchDiscussion) => { setDiscussion(next); setMobilePane('agent') }

  const [documentContext, setDocumentContext] = useState<ResearchDocumentWorkspaceContext | null>(null)
  const [centerRefreshKey, setCenterRefreshKey] = useState(0)
  const [mobilePane, setMobilePane] = useState<'center' | 'agent'>('center')
  const [historyRailTarget, setHistoryRailTarget] = useState<HTMLDivElement | null>(null)
  const [agentWidth, setAgentWidth] = useState(() => readAgentWidth(taskId))
  const resizePointer = useRef<number | null>(null)
  const layoutRef = useRef<HTMLDivElement | null>(null)

  const tool = toolIds.has(toolParam as ResearchWorkspaceTool)
    ? toolParam as ResearchWorkspaceTool
    : null

  useEffect(() => {
    if (!taskId || !tool) return
    rememberResearchWorkspaceResumePath(taskId, `${location.pathname}${location.search}${location.hash}`)
  }, [location.hash, location.pathname, location.search, taskId, tool])

  useEffect(() => {
    setDocumentContext(null)
  }, [tool])

  const resizeAgent = useCallback((clientX: number) => {
    const bounds = layoutRef.current?.getBoundingClientRect()
    if (!bounds?.width) return
    setAgentWidth(clampAgentWidth(Math.min(bounds.width - 360, bounds.right - clientX)))
  }, [])

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    resizePointer.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function finishResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (resizePointer.current !== event.pointerId) return
    resizePointer.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    try {
      window.localStorage.setItem(`qunxue.research-workspace.agent-width.v1:${taskId}`, String(agentWidth))
    } catch {
      // The current layout remains usable when storage is unavailable.
    }
  }

  function moveResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (resizePointer.current === event.pointerId) resizeAgent(event.clientX)
  }

  function handleResizeKey(event: React.KeyboardEvent<HTMLDivElement>) {
    const next = event.key === 'ArrowLeft' ? agentWidth + 24
      : event.key === 'ArrowRight' ? agentWidth - 24
        : event.key === 'Home' ? MIN_AGENT_WIDTH
          : event.key === 'End' ? MAX_AGENT_WIDTH
            : null
    if (next == null) return
    event.preventDefault()
    const width = clampAgentWidth(next)
    setAgentWidth(width)
    try {
      window.localStorage.setItem(`qunxue.research-workspace.agent-width.v1:${taskId}`, String(width))
    } catch {
      // Keyboard resizing remains available for this session.
    }
  }

  const updateMaterialLocation = useCallback((next: {
    materialId: string | null
    parseId: string | null
    segmentId: string | null
  }) => {
    if (!next.materialId) { navigate('/research/materials'); return }
    const params = new URLSearchParams(researchWorkspaceDestination(taskId, 'materials', next).split('?')[1])
    const batchRunId = new URLSearchParams(location.search).get('batch_run_id')
    if (batchRunId) params.set('batch_run_id', batchRunId)
    const destination = preserveConversation(`${researchWorkspaceDestination(taskId, 'materials')}?${params}`)
    if (`${location.pathname}${location.search}` !== destination) navigate(destination, { replace: true })
  }, [location.pathname, location.search, navigate, preserveConversation, taskId])

  const updateDocumentLocation = useCallback((next: ResearchDocumentWorkspaceContext) => {
    setDocumentContext((current) => current
      && current.mode === next.mode
      && current.documentId === next.documentId
      && current.sectionId === next.sectionId
      && current.documentVersion === next.documentVersion
      && current.theoryPlanId === next.theoryPlanId
      ? current
      : next)
    const nextTool = next.mode === 'framework' ? 'writing' : tool === 'map' ? 'map' : 'theory'
    const destination = preserveConversation(researchWorkspaceDestination(taskId, nextTool, {
      documentId: next.documentId,
      sectionId: next.sectionId,
      version: next.documentVersion,
    }))
    if (`${location.pathname}${location.search}` !== destination) navigate(destination, { replace: true })
  }, [location.pathname, location.search, navigate, preserveConversation, taskId, tool])

  if (!taskId) return <ErrorState detail="研究项目地址无效。" />
  if (task.isPending || navigation.isPending) return <LoadingState message="正在恢复研究项目" />
  if (task.isError || navigation.isError || !task.data || !navigation.data) {
    return <ErrorState
      title="研究项目暂时无法打开"
      detail="项目内容仍然保留，请稍后重试。"
      onRetry={() => { void Promise.all([task.refetch(), navigation.refetch()]) }}
    />
  }
  if (requestedConversationId && requestedConversationId !== knownConversationId) {
    if (conversationQuery.isPending) return <LoadingState message="正在恢复研究对话" />
    if (conversationQuery.isError || !conversationQuery.data) return <ErrorState
      detail="研究对话暂时无法打开。"
      onRetry={() => { void conversationQuery.refetch() }}
    />
    if (conversationQuery.data.task_id !== taskId) return <ErrorState detail="这段对话不属于当前研究项目。" />
  }
  if (!tool) {
    const restored = readResearchWorkspaceResumePath(taskId)
    const destination = restored
      ?? researchWorkspaceDestination(
        taskId,
        researchWorkspaceToolFromProject(task.data.lastCentralTool),
      )
    return <Navigate replace to={preserveConversation(destination)} />
  }

  const taskData = task.data
  const navigationData = navigation.data
  const position: ResearchWorkspacePosition = {
    materialId: searchParams.get('material_id'),
    parseId: searchParams.get('parse_id'),
    segmentId: searchParams.get('segment_id'),
    documentId: searchParams.get('document_id'),
    sectionId: searchParams.get('section_id'),
    version: searchParams.get('version') !== null && Number.isFinite(Number(searchParams.get('version')))
      ? Number(searchParams.get('version'))
      : null,
  }

  const MaterialsPanel = tool === 'materials' ? SharedMaterialsPilot : ResearchMaterialsPanel
  const enableMaterialKeyset = import.meta.env.VITE_RESEARCH_MATERIALS_KEYSET === '1' && tool === 'materials'
  const codingWorkspace = (tool === 'materials' || tool === 'analysis') && Boolean(position.materialId)
  const agentPanel = <ResearchAgentConversationPage
    embedded
    userId={userId}
    conversationId={requestedConversationId ?? knownConversationId ?? navigationData.conversation_id}
    knowledgeReleaseId={navigationData.knowledge_release_id}
    workspace="research"
    taskId={taskId}
    documentId={documentContext?.documentId ?? null}
    sectionId={documentContext?.sectionId ?? null}
    documentVersion={documentContext?.documentVersion ?? null}
    theoryPlanId={navigationData.current_theory_plan_id}
    onConversationStarted={syncConversationIdentity}
    onConversationChange={syncConversation}
    onTurnCompleted={() => setCenterRefreshKey((value) => value + 1)}
    composerAriaLabel="和 Agent 讨论当前研究材料与编码"
  />
  if (codingWorkspace) return <PageShell immersive wide><section className="coding-workspace" aria-label="研究编码工作区">
    <MaterialsPanel
      key={`${taskId}:coding`}
      taskId={taskId}
      presentation="workspace"
      enableMaterialKeyset={enableMaterialKeyset}
      initialMaterialId={position.materialId ?? null}
      initialParseId={position.parseId ?? null}
      initialSegmentId={position.segmentId ?? null}
      refreshKey={centerRefreshKey}
      onWorkspaceLocationChange={updateMaterialLocation}
      agentPanel={agentPanel}
      analysisPanel={<ResearchAnalysisPanel taskId={taskId} refreshKey={centerRefreshKey} embedded onChanged={() => setCenterRefreshKey((value) => value + 1)} />}
      workspaceNavigation={<div className="coding-workspace__navigation">
        <Link to="/research/materials" aria-label="返回材料库" title="返回材料库">‹</Link>
        <details><summary>{projectTitle(taskData, navigationData)}</summary><nav aria-label="研究工具">{tools.filter(({ id }) => id !== 'materials' && id !== 'analysis').map(({ id, label }) => <Link key={id} to={preserveConversation(researchWorkspaceDestination(taskId, id))}>{label}</Link>)}</nav></details>
      </div>}
    />
  </section></PageShell>

  const center = tool === 'materials'
    ? <MaterialsPanel key={enableMaterialKeyset ? taskId : undefined} taskId={taskId} presentation="workspace" enableMaterialKeyset={enableMaterialKeyset} onWorkspaceLocationChange={updateMaterialLocation} />
    : tool === 'analysis'
      ? <ResearchAnalysisPanel taskId={taskId} refreshKey={centerRefreshKey} />
      : tool === 'method'
      ? <MethodPlanWorkspace taskId={taskId} />
      : tool === 'archive'
        ? <ResearchArchivePanel taskId={taskId} />
      : (
          <ResearchDocumentCenter
            embedded
            userId={userId}
            workspaceMode={tool === 'writing' ? 'framework' : 'match'}
            focusDocument={tool !== 'map'}
            initialDocumentId={position.documentId ?? null}
            initialSectionId={position.sectionId ?? null}
            conversation={agentConversation}
            streamingTurn={streamingTurn}
            onDiscuss={discuss}
            onOpenCitation={(id) => setCitationRequest({ id, key: Date.now() })}
            refreshKey={centerRefreshKey}
            onWorkspaceContextChange={updateDocumentLocation}
          />
        )

  return (
    <PageShell workspace wide railContentRef={setHistoryRailTarget}>
      <PageContent>
        <main className="research-project-workspace" aria-label="研究项目工作区">
          <header className="research-project-workspace__header">
            {/*
              顶栏只留一行：返回入口和项目名。原先还有「已有研究」这类分类词和阶段副标题，
              它们跟中心工具自己的标题栏结构一模一样（返回 | 眉标+标题 / 副行 + 右侧控件），
              两条叠在一起就成了同一个模板出现两遍。阶段和方法在地图与方法页里都看得到，
              这里不必重复。
            */}
            <div className="research-project-workspace__identity">
              <Link to="/app?research=all">全部研究</Link>
              <h1>{projectTitle(taskData, navigationData)}</h1>
            </div>
            <nav className="research-project-workspace__tools" aria-label="研究中心工具">
              {tools.map(({ id, label, icon: Icon }) => (
                <Link
                  key={id}
                  to={preserveConversation(researchWorkspaceDestination(taskId, id))}
                  aria-current={tool === id ? 'page' : undefined}
                  onClick={() => setMobilePane('center')}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </Link>
              ))}
            </nav>
          </header>

          <div className="research-project-workspace__mobile-switcher" role="group" aria-label="移动工作区视图">
            <button type="button" aria-pressed={mobilePane === 'center'} onClick={() => setMobilePane('center')}>
              内容
            </button>
            <button type="button" aria-pressed={mobilePane === 'agent'} onClick={() => setMobilePane('agent')}>
              Agent
            </button>
          </div>

          <div
            ref={layoutRef}
            className="research-project-workspace__layout"
            data-mobile-pane={mobilePane}
            data-testid="research-workspace-layout"
            style={{ '--research-agent-width': `${agentWidth}px` } as CSSProperties}
          >
            <section className="research-project-workspace__center" aria-label="中心工具区">
              {center}
            </section>
            <div
              className="research-project-workspace__separator"
              role="separator"
              tabIndex={0}
              aria-label="调整 Agent 对话栏宽度"
              aria-orientation="vertical"
              aria-valuemin={MIN_AGENT_WIDTH}
              aria-valuemax={MAX_AGENT_WIDTH}
              aria-valuenow={agentWidth}
              onKeyDown={handleResizeKey}
              onPointerDown={startResize}
              onPointerMove={moveResize}
              onPointerUp={finishResize}
              onPointerCancel={finishResize}
            />
            <div className="research-project-workspace__agent">
              <ResearchAgentConversationPage
                showConversationManagement
                historyRailTarget={historyRailTarget}
                embedded
                userId={userId}
                conversationId={requestedConversationId ?? knownConversationId ?? navigationData.conversation_id}
                knowledgeReleaseId={navigationData.knowledge_release_id}
                workspace="research"
                taskId={taskId}
                documentId={documentContext?.documentId ?? null}
                sectionId={documentContext?.sectionId ?? null}
                documentVersion={documentContext?.documentVersion ?? null}
                theoryPlanId={navigationData.current_theory_plan_id}
                onConversationStarted={syncConversationIdentity}
                onConversationChange={syncConversation}
                onStreamingTurnChange={setStreamingTurn}
                discussion={discussion}
                onClearDiscussion={() => setDiscussion(null)}
                citationRequest={citationRequest}
                enableResearchGuidance={Boolean(navigationData.phenomenon_summary)}
                onTurnCompleted={() => setCenterRefreshKey((value) => value + 1)}
                composerAriaLabel={`和 Agent 讨论当前${tools.find((item) => item.id === tool)?.label ?? '研究'}`}
              />
            </div>
          </div>
        </main>
      </PageContent>
    </PageShell>
  )
}
