import { BrandLoading } from '../../ui/BrandLoading'
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import type { Dispatch, PropsWithChildren, ReactNode, Ref, SetStateAction } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router'
import {
  BellIcon,
  CaretDownIcon,
  BooksIcon,
  GraduationCapIcon,
  ChatCircleDotsIcon,
  DotsThreeIcon,
  FileTextIcon,
  HouseIcon,
  ListIcon,
  SignOutIcon,
  PlusIcon,
  SidebarSimpleIcon,
  ToolboxIcon,
  TreeStructureIcon,
  UserCircleIcon,
  XIcon,
} from '@phosphor-icons/react'

import { useAccount } from '../../modules/account'
import { RoadshowPanel } from './RoadshowPanel'
import { useRoadshowSettings } from './roadshowState'
import { SettingsModal } from './SettingsModal'
import { useAppLocale } from '../../i18n/appLocale'
import { AppFrameShader } from './AppFrameShader'
import { getAppNavigationCopy } from './appNavigationCopy'
import { NetworkStatusNotice } from './NetworkStatusNotice'
import { useMobileViewport } from './useMobileViewport'

type PageTitleProps = {
  eyebrow: string
  title: string
  lede?: string
}

type RailState = {
  collapsed: boolean
  setCollapsed: Dispatch<SetStateAction<boolean>>
}

const RailStateContext = createContext<RailState | null>(null)

/** 侧栏宽度属于顶层应用状态，不随中间内容的路由切换重置。 */
export function RailStateProvider({ children }: PropsWithChildren) {
  const [collapsed, setCollapsed] = useState(false)
  return (
    <RailStateContext.Provider value={{ collapsed, setCollapsed }}>
      {children}
    </RailStateContext.Provider>
  )
}

function ProductMark() {
  return (
    <span className="product-mark" aria-hidden="true" />
  )
}

function PrimaryNavigation({
  className,
  label,
  compact = false,
  mobile = false,
  moreExpanded = false,
  onMore,
  onKnowledgeOpen,
  conversationHref,
  railCollapsed = false,
  onExpandRail,
}: {
  className: string
  label: string
  compact?: boolean
  mobile?: boolean
  moreExpanded?: boolean
  onMore?: () => void
  onKnowledgeOpen?: () => void
  conversationHref?: string
  railCollapsed?: boolean
  onExpandRail?: () => void
}) {
  const { locale } = useAppLocale()
  const { controls, destinations, knowledge } = getAppNavigationCopy(locale)
  const location = useLocation()
  const scope = new URLSearchParams(location.search).get('scope')
  const inKnowledge = location.pathname !== '/knowledge/graph' && (location.pathname === '/knowledge' || location.pathname.startsWith('/knowledge/'))
  const activeLibrary = inKnowledge
    ? scope === 'frontier' ? 'frontier' : scope === 'courses' ? 'courses' : 'discipline'
    : null
  const [knowledgeOpen, setKnowledgeOpen] = useState(!mobile && inKnowledge)
  const childrenId = useId()
  useEffect(() => {
    setKnowledgeOpen(!mobile && inKnowledge)
  }, [mobile, inKnowledge, scope, location.pathname])
  const knowledgeItems = [
    { key: 'discipline', href: '/knowledge', label: knowledge.discipline },
    { key: 'courses', href: '/knowledge?scope=courses', label: knowledge.courses },
    { key: 'frontier', href: '/knowledge?scope=frontier', label: knowledge.frontier },
  ]
  const expanded = knowledgeOpen && (mobile || !railCollapsed)
  const navigationItems = [
    { href: '/app', label: destinations.workbench.label, mobileLabel: destinations.workbench.compact, icon: HouseIcon, end: true },
    { href: '/agent', label: destinations.agent, mobileLabel: 'Agent', icon: ChatCircleDotsIcon, end: true },
    { href: '/research/new', label: destinations.newResearch.label, mobileLabel: destinations.newResearch.compact, icon: PlusIcon },
    { href: '/research/tools', label: destinations.tools.label, mobileLabel: destinations.tools.compact, icon: ToolboxIcon, end: true },
    { href: '/research/materials', label: destinations.myResearch.label, mobileLabel: destinations.myResearch.compact, icon: FileTextIcon, end: true },
    { href: '/courses', label: destinations.courses, mobileLabel: destinations.courses, icon: GraduationCapIcon },
    { href: '/knowledge', label: destinations.knowledgeBase.label, mobileLabel: destinations.knowledgeBase.compact, icon: BooksIcon, end: true },
    { href: '/knowledge/graph', label: destinations.knowledgeGraph.label, mobileLabel: destinations.knowledgeGraph.compact, icon: TreeStructureIcon },
  ]
  const visibleItems = mobile
    ? navigationItems.filter(({ href }) => [
      '/app',
      '/agent',
      '/research/new',
      '/research/materials',
      '/knowledge',
    ].includes(href))
    : navigationItems
  return (
    <nav className={className} aria-label={label}>
      {visibleItems.map(({ href, label: itemLabel, mobileLabel, icon: NavigationIcon, end }) => href === '/knowledge' ? (
        <div className="knowledge-navigation" key={href} onKeyDown={(event) => {
          if (event.key === 'Escape' && expanded) {
            event.preventDefault(); event.stopPropagation()
            setKnowledgeOpen(false)
            event.currentTarget.querySelector('button')?.focus()
          }
        }}>
          <button
            type="button"
            className="knowledge-navigation__toggle"
            aria-label={itemLabel}
            aria-expanded={expanded}
            aria-controls={childrenId}
            data-active={inKnowledge || undefined}
            title={itemLabel}
            onClick={() => {
              if (mobile && !knowledgeOpen) onKnowledgeOpen?.()
              if (railCollapsed && !mobile) {
                onExpandRail?.()
                setKnowledgeOpen(true)
              } else setKnowledgeOpen((open) => !open)
            }}
          >
            <span className="navigation-icon" aria-hidden="true"><BooksIcon size={18} /></span>
            <span className="navigation-label">{compact ? mobileLabel : itemLabel}</span>
            <CaretDownIcon className="knowledge-navigation__chevron" size={14} aria-hidden="true" />
          </button>
          <div id={childrenId} className="knowledge-navigation__children" hidden={!expanded}>
            {knowledgeItems.map((item) => (
              <Link key={item.key} to={item.href}
                aria-current={activeLibrary === item.key ? 'page' : undefined}
                onClick={() => { if (mobile) setKnowledgeOpen(false) }}>
                {item.label}
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <NavLink key={href} to={href === '/agent' && conversationHref ? conversationHref : href} end={end}>
          <span className="navigation-icon" aria-hidden="true">
            <NavigationIcon size={18} weight="regular" />
          </span>
          <span className="navigation-label">{compact ? mobileLabel : itemLabel}</span>
        </NavLink>
      ))}
      {mobile ? (
        <button
          className="mobile-navigation__more"
          type="button"
          aria-expanded={moreExpanded}
          aria-controls="mobile-more-panel"
          onClick={() => { setKnowledgeOpen(false); onMore?.() }}
        >
          <span className="navigation-icon" aria-hidden="true">
            <DotsThreeIcon size={20} weight="bold" />
          </span>
          <span className="navigation-label">{controls.more}</span>
        </button>
      ) : null}
    </nav>
  )
}

export function PageShell({
  children,
  workspace = false,
  immersive = false,
  wide = false,
  shader = false,
  backdrop,
  defaultRailCollapsed = false,
  railContent,
  railContentRef,
}: PropsWithChildren<{
  workspace?: boolean
  immersive?: boolean
  wide?: boolean
  shader?: boolean
  backdrop?: ReactNode
  defaultRailCollapsed?: boolean
  railContent?: ReactNode
  railContentRef?: Ref<HTMLDivElement>
}>) {
  const account = useAccount()
  const roadshow = useRoadshowSettings()
  const [developerOpen, setDeveloperOpen] = useState(false)
  const { locale } = useAppLocale()
  const { account: accountCopy, controls, destinations, notifications } = getAppNavigationCopy(locale)
  const navigate = useNavigate()
  const location = useLocation()
  const conversationParams = new URLSearchParams(location.search)
  const conversationId = conversationParams.get('conversation_id')
  const isConversationPage = location.pathname === '/agent' || location.pathname === '/research/new' || /^\/research\/[^/]+\/workspace/.test(location.pathname)
  const viewParams = new URLSearchParams()
  for (const key of ['conversation_id', 'task_id', 'knowledge_release_id']) {
    const value = conversationParams.get(key)
    if (value) viewParams.set(key, value)
  }
  const projectId = location.pathname.match(/^\/research\/([^/]+)\/workspace/)?.[1]
  if (projectId && !viewParams.has('task_id')) viewParams.set('task_id', decodeURIComponent(projectId))
  const conversationHref = conversationId && isConversationPage ? `/agent?${viewParams}` : undefined
  const viewDestination = conversationId && isConversationPage
    ? `${location.pathname === '/agent' ? '/research/new' : '/agent'}?${viewParams}` : null
  const viewLabel = location.pathname === '/agent' ? controls.researchCanvas : controls.conversationView
  const [logoutFailed, setLogoutFailed] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 760)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const drawerRef = useRef<HTMLElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const notificationButtonRef = useRef<HTMLButtonElement>(null)
  useMobileViewport(narrow && !immersive)
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth <= 760)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => { setDrawerOpen(false); setNotificationsOpen(false) }, [location.pathname, location.search, narrow])
  useEffect(() => {
    if (!narrow || !drawerOpen || immersive) return
    const overflow = document.body.style.overflow
    const trigger = menuButtonRef.current
    document.body.style.overflow = 'hidden'
    drawerRef.current?.querySelector<HTMLButtonElement>('[data-close-drawer]')?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape') {
        if (drawerRef.current?.querySelector('.agent-conversation-history__popover')) return
        event.preventDefault(); setDrawerOpen(false); return
      }
      if (event.key !== 'Tab') return
      const controls = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), summary, [tabindex="0"]') ?? []).filter(element => !element.closest('[hidden], [inert]') && element.getClientRects().length > 0)
      const first = controls[0], last = controls.at(-1)
      if (!first || !last) return
      if (event.shiftKey && (document.activeElement === first || !drawerRef.current?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (document.activeElement === last || !drawerRef.current?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); document.body.style.overflow = overflow; if (trigger?.isConnected) trigger.focus({ preventScroll: true }) }
  }, [narrow, drawerOpen, immersive])
  const [notificationFilter, setNotificationFilter] = useState<'all' | 'updates' | 'messages'>('all')
  const sharedRailState = useContext(RailStateContext)
  const [localRailCollapsed, setLocalRailCollapsed] = useState(defaultRailCollapsed)
  const railCollapsed = sharedRailState?.collapsed ?? localRailCollapsed
  const setRailCollapsed = sharedRailState?.setCollapsed ?? setLocalRailCollapsed
  const sidebarControlLabel = narrow ? controls.closeMenu : railCollapsed ? controls.expandSidebar : controls.collapseSidebar
  const accountName = account.sessionState.status === 'authenticated'
    ? account.sessionState.session.user.displayName ?? accountCopy.researcher
    : accountCopy.researcher
  const accountInitial = Array.from(accountName.trim())[0] ?? accountCopy.initial

  async function logout() {
    setLogoutFailed(false)
    try {
      await account.logout(() => {
        navigate('/', { replace: true, state: { loggedOut: true } })
      })
    } catch {
      setLogoutFailed(true)
    }
  }

  return (
    <div className={[
      'app-frame',
      immersive ? 'app-frame--immersive' : '',
      railCollapsed && !immersive && !narrow ? 'app-frame--rail-collapsed' : '',
    ].filter(Boolean).join(' ')}>
      {immersive ? null : (
        <div className="app-frame__backdrop" aria-hidden="true">
          {backdrop ?? (shader ? <AppFrameShader /> : null)}
        </div>
      )}
      <NetworkStatusNotice />
      {immersive ? null : (
        <>
          <a className="skip-link" href="#main-content">{controls.skipToContent}</a>
          {narrow ? <header className="masthead mobile-masthead" inert={drawerOpen}>
            <button ref={menuButtonRef} className="mobile-masthead__action" type="button" aria-label={controls.openMenu} aria-expanded={drawerOpen} aria-controls="application-navigation" onClick={() => setDrawerOpen(true)}><ListIcon size={22} aria-hidden="true" /></button>
            <Link className="wordmark" to="/app" aria-label={controls.brand}><ProductMark /><strong>群学致知</strong></Link>
            <Link className="mobile-masthead__action" to="/research/new" aria-label={destinations.newResearch.label}><PlusIcon size={22} aria-hidden="true" /></Link>
          </header> : null}
          {narrow && drawerOpen ? <button className="mobile-drawer-backdrop" type="button" tabIndex={-1} aria-label={controls.closeMenu} onClick={() => setDrawerOpen(false)} /> : null}

          <aside ref={drawerRef} id="application-navigation" className={`desktop-rail${railCollapsed && !narrow ? ' desktop-rail--collapsed' : ''}${narrow && drawerOpen ? ' desktop-rail--mobile-open' : ''}`} aria-label={controls.drawer} role={narrow ? 'dialog' : undefined} aria-modal={narrow && drawerOpen || undefined} aria-hidden={narrow && !drawerOpen || undefined} inert={narrow && !drawerOpen} onClick={event => { if (narrow && (event.target as HTMLElement).closest('a[href]')) setDrawerOpen(false) }}>
            <div className="desktop-rail__topbar">
              <Link className="desktop-rail__brand" to="/app" aria-label={controls.brand}>
                <ProductMark />
                <strong>群学致知</strong>
              </Link>
              <button
                data-close-drawer={narrow || undefined}
                className="desktop-rail__collapse"
                type="button"
                aria-label={sidebarControlLabel}
                title={sidebarControlLabel}
                onClick={() => narrow ? setDrawerOpen(false) : setRailCollapsed((collapsed) => !collapsed)}
              >
                {narrow ? <XIcon size={22} aria-hidden="true" /> : <SidebarSimpleIcon size={18} weight="regular" />}
              </button>
            </div>
            <div className="desktop-rail__body">
              <PrimaryNavigation railCollapsed={railCollapsed && !narrow} onExpandRail={() => setRailCollapsed(false)} conversationHref={conversationHref} className="desktop-navigation" label={narrow ? controls.mobileNavigation : controls.mainNavigation} />
              {viewDestination ? <nav className="desktop-navigation" aria-label={controls.conversationViews}>
                <Link to={viewDestination}>
                  <span className="navigation-icon" aria-hidden="true"><ChatCircleDotsIcon size={18} /></span>
                  <span className="navigation-label">{viewLabel}</span>
                </Link>
              </nav> : null}
              {railContent || railContentRef ? (
                <div ref={railContentRef} className="desktop-rail__secondary">{railContent}</div>
              ) : null}
            </div>
            <div className="desktop-rail__account">
              {account.sessionState.status === 'authenticated' ? (
                <>
                  <NavLink
                    className="desktop-rail__identity"
                    to="/settings" state={{ settingsBackground: location }}
                    aria-label={accountCopy.nameLabel(accountName)}
                    title={accountName}
                  >
                    <span className="desktop-rail__avatar" aria-hidden="true">{accountInitial}</span>
                    <strong>{accountName}</strong>
                  </NavLink>
                  <button
                    ref={notificationButtonRef}
                    className="desktop-rail__notifications"
                    type="button"
                    aria-label={roadshow.data ? '开发者选项' : notifications.title}
                    aria-expanded={roadshow.data ? developerOpen : notificationsOpen}
                    aria-controls={roadshow.data ? undefined : "desktop-notifications"}
                    title={roadshow.data ? '开发者选项' : notifications.title}
                    onClick={() => roadshow.data ? setDeveloperOpen(true) : setNotificationsOpen((open) => !open)}
                  >
                    <BellIcon size={19} weight="regular" aria-hidden="true" />
                    <span className="desktop-rail__notification-dot" aria-hidden="true" />
                  </button>
                  {narrow ? <button className="desktop-rail__logout" type="button" aria-label={logoutFailed ? accountCopy.signOutFailed : accountCopy.signOut} title={accountCopy.signOut} onClick={() => void logout()}><SignOutIcon size={20} aria-hidden="true" /></button> : null}
                  {developerOpen && roadshow.data ? <SettingsModal label="开发者选项" onClose={() => setDeveloperOpen(false)}><RoadshowPanel initial={roadshow.data} onClose={() => setDeveloperOpen(false)} /></SettingsModal> : null}
                  {notificationsOpen ? (
                    <div className="desktop-rail__notification-panel" id="desktop-notifications" aria-label={notifications.panel} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setNotificationsOpen(false); notificationButtonRef.current?.focus() } }}>
                      {narrow ? <button className="mobile-notifications-close" type="button" aria-label={notifications.close} onClick={() => { setNotificationsOpen(false); notificationButtonRef.current?.focus() }}><XIcon size={20} aria-hidden="true" /></button> : null}
                      <h2>{notifications.title}</h2>
                      <div className="desktop-rail__notification-tabs" role="tablist" aria-label={notifications.categories}>
                        {([
                          ['all', notifications.filters.all],
                          ['updates', notifications.filters.updates],
                          ['messages', notifications.filters.messages],
                        ] as const).map(([filter, label]) => (
                          <button
                            key={filter}
                            type="button"
                            role="tab"
                            aria-selected={notificationFilter === filter}
                            onClick={() => setNotificationFilter(filter)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {notificationFilter === 'updates' || notificationFilter === 'all' ? (
                        <article className="desktop-rail__notification-item">
                          <strong>{notifications.deepResearch.title}</strong>
                          <p>{notifications.deepResearch.body}</p>
                          <time dateTime="2026-09-04">{notifications.deepResearch.date}</time>
                        </article>
                      ) : null}
                      {notificationFilter === 'messages' || notificationFilter === 'all' ? (
                        <article className="desktop-rail__notification-item">
                          <strong>{notifications.serviceDelay.title}</strong>
                          <p>{notifications.serviceDelay.body}</p>
                          <time dateTime="2026-09-03">{notifications.serviceDelay.date}</time>
                        </article>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : account.sessionState.status === 'loading' ? (
                <BrandLoading compact message={accountCopy.checking} />
              ) : (
                <NavLink to="/login" aria-label={accountCopy.signIn} title={accountCopy.signIn}>
                  <UserCircleIcon size={18} weight="regular" />
                </NavLink>
              )}
            </div>
          </aside>
        </>
      )}

      <main className={[
        'page-shell',
        workspace ? 'page-shell--workspace' : '',
        immersive ? 'page-shell--immersive' : '',
        wide ? 'page-shell--wide' : '',
      ].filter(Boolean).join(' ')} id="main-content" inert={!immersive && narrow && drawerOpen}>{children}</main>

    </div>
  )
}

export function PageTitle({ eyebrow, title, lede }: PageTitleProps) {
  return (
    <header className="page-title">
      <p className="eyebrow">{eyebrow}</p>
      <h1 className="display-title">{title}</h1>
      {lede ? <p className="page-title__lede">{lede}</p> : null}
    </header>
  )
}

export function PageContent({ children }: { children: ReactNode }) {
  return <section className="page-content">{children}</section>
}
