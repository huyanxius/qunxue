import { CourseInvitationRoute } from './courses/CourseInvitationRoute'
import { CoursesPage } from './courses/CoursesPage'
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router'
import { lazy, type ReactNode } from 'react'

import {
  AccountSettingsPage,
  AdminUsersPage,
  AdminOperationsPage,
  ForgotPasswordPage,
  LoginPage,
  PasswordResetPage,
  RegisterPage,
  useAccount,
} from '../modules/account'
import {
  KnowledgeEntryRoute,
  KnowledgeExplorerRoute,
  KnowledgeGraphRoute,
} from './KnowledgeRoutes'
import { ResearchTaskNavigationRoute } from './ResearchTaskNavigationRoute'
import { ResearchAgentPage } from './agent/ResearchAgentPage'
import { NewResearchWorkspacePage } from './agent/NewResearchWorkspacePage'
import { ExistingResearchEntryPage } from './research/ExistingResearchEntryPage'
import { ResearchToolsPage } from './research-tools/ResearchToolsPage'
import { ResearchProjectWorkspacePage } from './research-workspace/ResearchProjectWorkspacePage'
import { legacyResearchWorkspaceDestination } from './research-workspace/researchProjectWorkspaceModel'
import { FoundationPage } from './foundation/FoundationPage'
import { FeaturesPage, DocsPage } from './site/ProductPages'
import { AppHomePage } from './home/AppHomePage'
import { PageContent, PageShell, RailStateProvider } from './ui/PageShell'
import { BrandLoading } from '../ui/BrandLoading'
import { ErrorState } from '../ui/FeedbackStates'
import { NotFoundRoute, ResearchRouteBoundary, SessionRecoveryState } from './RouteFeedback'
import { RouteMotionSurface } from './route-motion'
import { SettingsModal } from './ui/SettingsModal'

// Materials and its UI pilot stay behind the route instead of growing the startup bundle.
const ResearchMaterialsPage = lazy(() => import('./research/ResearchMaterialsPage').then(({ ResearchMaterialsPage }) => ({ default: ResearchMaterialsPage })))

export type SessionState =
  | { status: 'loading' }
  | { status: 'authenticated' }
  | { status: 'anonymous' }
  | { status: 'expired' }
  | { status: 'error' }

type AppRoutesProps = {
  sessionState?: SessionState
}

function loginRedirect(value: string | null) {
  if (!value?.startsWith('/')) return '/app'

  const origin = 'https://qunxue.local'
  try {
    const target = new URL(value, origin)
    return target.origin === origin
      ? `${target.pathname}${target.search}${target.hash}`
      : '/app'
  } catch {
    return '/app'
  }
}

function LoginRoute({ sessionState }: { sessionState: SessionState }) {
  const { search } = useLocation()
  const navigate = useNavigate()
  const account = useAccount()
  const destination = loginRedirect(new URLSearchParams(search).get('redirect'))

  if (sessionState.status === 'authenticated') {
    return <Navigate replace to={destination} />
  }

  return (
    <PageShell immersive>
      <LoginPage
        onLogin={account.login}
        onAuthenticated={() => navigate(destination, { replace: true })}
        registerHref={`/register?redirect=${encodeURIComponent(destination)}`}
        sessionExpired={sessionState.status === 'expired'}
      />
    </PageShell>
  )
}

function RegisterRoute({ sessionState }: { sessionState: SessionState }) {
  const { search } = useLocation()
  const navigate = useNavigate()
  const account = useAccount()
  const destination = loginRedirect(new URLSearchParams(search).get('redirect'))

  if (sessionState.status === 'authenticated') {
    return <Navigate replace to={destination} />
  }

  return (
    <PageShell immersive>
      <RegisterPage
        onRegister={account.register}
        onSendRegistrationCode={account.sendRegistrationCode}
        onAuthenticated={() => navigate(destination, { replace: true })}
        loginHref={`/login?redirect=${encodeURIComponent(destination)}`}
      />
    </PageShell>
  )
}

function NewResearchRoute({ userId }: { userId: string | null }) {
  return <NewResearchWorkspacePage userId={userId} />
}

function AccountSettingsRoute() {
  const location = useLocation()
  const account = useAccount()
  const navigate = useNavigate()
  const returnToPublicHome = () => navigate('/', { replace: true, state: { loggedOut: true } })
  const leaveAccount = () => {
    void account.logout().then(() => {
      window.setTimeout(returnToPublicHome, 0)
    }).catch(() => {
      returnToPublicHome()
    })
  }
  return (
    <SettingsModal onClose={() => location.state?.settingsBackground ? navigate(-1) : navigate('/app', { replace: true })}>
        <AccountSettingsPage
          initialSection={new URLSearchParams(location.search).get('section') === 'credits'
            ? 'credits' : 'profile'}
          onLogout={leaveAccount}
          onProfileUpdated={() => account.retrySession()}
          onSessionExpired={() => account.retrySession()}
          onAccountDeactivated={leaveAccount}
          onAccountDeleted={leaveAccount}
        />
    </SettingsModal>
  )
}

function AdminUsersRoute() {
  const navigate = useNavigate()
  return (
    <PageShell wide>
      <PageContent>
        <AdminUsersPage
          onForbidden={() => navigate('/settings', { replace: true })}
          onSessionExpired={() => navigate('/login?redirect=%2Fadmin%2Fusers', { replace: true })}
        />
      </PageContent>
    </PageShell>
  )
}

function AdminOperationsRoute() {
  const navigate = useNavigate()
  return (
    <PageShell wide>
      <PageContent>
        <AdminOperationsPage
          onForbidden={() => navigate('/settings', { replace: true })}
          onSessionExpired={() => navigate('/login?redirect=%2Fadmin%2Foperations', { replace: true })}
        />
        <button className="admin-ops-back" type="button" onClick={() => navigate('/admin/users')}>返回用户管理</button>
      </PageContent>
    </PageShell>
  )
}

function PasswordResetRoute() {
  const { token: pathToken = '' } = useParams<{ token: string }>()
  const location = useLocation()
  const token = pathToken || new URLSearchParams(location.hash.slice(1)).get('token') || ''
  return (
    <PageShell immersive>
      <PasswordResetPage token={token} loginHref="/login" />
    </PageShell>
  )
}

function LegacyResearchWorkspaceRedirect() {
  const location = useLocation()
  const destination = legacyResearchWorkspaceDestination(
    `${location.pathname}${location.search}${location.hash}`,
  )
  return destination
    ? <Navigate replace to={destination} />
    : <ErrorState detail="研究工作区地址无效。" />
}

function ResearchMaterialsRoute({ userId }: { userId: string | null }) {
  const location = useLocation()
  const destination = legacyResearchWorkspaceDestination(
    `${location.pathname}${location.search}${location.hash}`,
  )
  return destination
    ? <Navigate replace to={destination} />
    : <ResearchMaterialsPage userId={userId} />
}

function ProtectedRoute({
  sessionState,
  children,
}: {
  sessionState: SessionState
  children: ReactNode
}) {
  const { retrySession } = useAccount()
  const location = useLocation()

  if (sessionState.status === 'loading') {
    return <BrandLoading fullscreen message="正在确认登录状态" />
  }
  if (sessionState.status === 'authenticated') return children
  if (sessionState.status === 'error') {
    return <SessionRecoveryState onRetry={retrySession} />
  }

  const redirect = `${location.pathname}${location.search}${location.hash}`
  return <Navigate replace to={`/login?redirect=${encodeURIComponent(redirect)}`} />
}

export function AppRoutes({
  sessionState,
}: AppRoutesProps) {
  const account = useAccount()
  const location = useLocation()
  const resolvedSessionState: SessionState = sessionState ?? account.sessionState
  const settingsOpen = location.pathname === '/settings' && resolvedSessionState.status === 'authenticated'
  const settingsBackground = settingsOpen ? location.state?.settingsBackground : undefined
  const isLoggedOutNavigation = Boolean(
    location.state && typeof location.state === 'object' && 'loggedOut' in location.state,
  )
  const authenticatedUserId = account.sessionState.status === 'authenticated'
    ? account.sessionState.session.user.userId
    : null
  const authenticatedSessionId = account.sessionState.status === 'authenticated'
    ? account.sessionState.session.sessionId
    : null
  // Query eviction does not clear component-local drafts, passwords or export links.
  const pageSessionKey = JSON.stringify([authenticatedUserId, authenticatedSessionId])
  const protectedRoute = (element: ReactNode) => (
    <ProtectedRoute sessionState={resolvedSessionState}>{element}</ProtectedRoute>
  )
  const productHome = (
    <FoundationPage authenticated={resolvedSessionState.status === 'authenticated'} />
  )

  return (
    <RailStateProvider key={pageSessionKey}>
      <RouteMotionSurface>
        <Routes location={settingsOpen ? settingsBackground ?? { pathname: '/app' } : location}>
      <Route
        path="/"
        element={resolvedSessionState.status === 'authenticated' && !isLoggedOutNavigation
          ? <Navigate replace to="/app" />
          : productHome}
      />
      <Route path="/welcome" element={productHome} />
      <Route path="/features" element={<FeaturesPage authenticated={resolvedSessionState.status === 'authenticated'} />} />
      <Route path="/docs" element={<DocsPage authenticated={resolvedSessionState.status === 'authenticated'} />} />
      <Route path="/app" element={protectedRoute(<AppHomePage />)} />
      <Route path="/agent" element={protectedRoute(<ResearchAgentPage userId={authenticatedUserId} introSessionId={authenticatedSessionId} />)} />
      <Route path="/knowledge" element={<KnowledgeExplorerRoute />} />
      <Route path="/knowledge/graph" element={<KnowledgeGraphRoute />} />
      <Route path="/knowledge/:knowledge_id" element={<KnowledgeEntryRoute />} />
      <Route path="/research/new" element={protectedRoute(<NewResearchRoute userId={authenticatedUserId} />)} />
      <Route path="/research/existing" element={protectedRoute(<ExistingResearchEntryPage />)} />
      <Route path="/research/tools" element={protectedRoute(<ResearchToolsPage />)} />
      <Route path="/courses/join" element={<CourseInvitationRoute>{protectedRoute(<CoursesPage />)}</CourseInvitationRoute>} />
      <Route path="/courses/*" element={protectedRoute(<CoursesPage />)} />
      <Route path="/research/materials" element={protectedRoute(<ResearchMaterialsRoute userId={authenticatedUserId} />)} />
      <Route
        path="/research/:task_id"
        element={protectedRoute(<ResearchTaskNavigationRoute>{null}</ResearchTaskNavigationRoute>)}
      />
      <Route
        path="/research/:task_id/workspace/:tool?"
        element={protectedRoute(<ResearchRouteBoundary><ResearchProjectWorkspacePage userId={authenticatedUserId} /></ResearchRouteBoundary>)}
      />
      <Route
        path="/research/:task_id/phenomenon"
        element={protectedRoute(<LegacyResearchWorkspaceRedirect />)}
      />
      <Route
        path="/research/:task_id/match"
        element={protectedRoute(<LegacyResearchWorkspaceRedirect />)}
      />
      <Route
        path="/research/:task_id/framework"
        element={protectedRoute(<LegacyResearchWorkspaceRedirect />)}
      />
      <Route
        path="/research/:task_id/method"
        element={protectedRoute(<LegacyResearchWorkspaceRedirect />)}
      />
      <Route path="/login" element={<LoginRoute sessionState={resolvedSessionState} />} />
      <Route path="/register" element={<RegisterRoute sessionState={resolvedSessionState} />} />
      <Route path="/forgot-password" element={<PageShell immersive><ForgotPasswordPage loginHref="/login" /></PageShell>} />
      <Route path="/password-reset" element={<PasswordResetRoute />} />
      <Route path="/password-reset/:token" element={<PasswordResetRoute />} />
      <Route path="/my" element={protectedRoute(<Navigate replace to="/app?research=all" />)} />
      <Route path="/settings" element={protectedRoute(<AccountSettingsRoute />)} />
      <Route path="/admin/users" element={protectedRoute(<AdminUsersRoute />)} />
      <Route path="/admin/operations" element={protectedRoute(<AdminOperationsRoute />)} />
      <Route path="*" element={<NotFoundRoute />} />
        </Routes>
      </RouteMotionSurface>
      {settingsOpen ? <Routes><Route path="/settings" element={protectedRoute(<AccountSettingsRoute />)} /></Routes> : null}
    </RailStateProvider>
  )
}

export function App() {
  return (
    <BrowserRouter useTransitions={false}>
      <AppRoutes />
    </BrowserRouter>
  )
}
