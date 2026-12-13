import { CaretDownIcon, CaretRightIcon, FolderIcon, FolderOpenIcon, PlusIcon } from '@phosphor-icons/react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { groupProjectConversations } from '../../modules/research-projects'
import type { AgentConversationSummary } from '../../modules/research-agent'
import { useAppLocale } from '../../i18n/appLocale'
import { railIconButton } from '../../ui/railControls'
import { ProjectActionsMenu } from './ProjectActionsMenu'
import { agentProjectShellCopy } from './projectShellCopy'

export function ProjectConversationList({ projects, conversations, activeTaskId, onStart, onStartIndependent, onDeleteProject, renderConversation }: {
  projects: { task_id: string; project_title: string; status: string }[]
  conversations: AgentConversationSummary[]
  activeTaskId: string | null
  onStart: (taskId: string) => void
  onStartIndependent?: () => void
  onDeleteProject?: (taskId: string) => Promise<void>
  renderConversation: (conversation: AgentConversationSummary) => ReactNode
}) {
  const { locale } = useAppLocale()
  const copy = agentProjectShellCopy(locale).list
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(activeTaskId ? [activeTaskId] : []))
  useEffect(() => {
    if (activeTaskId) setExpanded((current) => new Set([...current, activeTaskId]))
  }, [activeTaskId])
  const groups = groupProjectConversations(projects, conversations)
  return <div className="project-conversation-list">
    {groups.projects.map(({ project, conversations: items }) => {
      const open = expanded.has(project.task_id)
      return <section role="group" aria-label={project.project_title} key={project.task_id} className="project-conversation-list__project">
        <div className="project-conversation-list__heading" data-current={activeTaskId === project.task_id || undefined}>
          <button type="button" aria-expanded={open} onClick={() => setExpanded((current) => {
            const next = new Set(current)
            if (open) next.delete(project.task_id)
            else next.add(project.task_id)
            return next
          })} title={project.project_title}>
            {open ? <CaretDownIcon size={12} /> : <CaretRightIcon size={12} />}
            {open ? <FolderOpenIcon size={18} /> : <FolderIcon size={18} />}
            <span>{project.project_title}</span>
          </button>
          {onDeleteProject ? <ProjectActionsMenu taskId={project.task_id} title={project.project_title} onDelete={onDeleteProject} /> : null}
          {project.status !== 'archived' ? <button type="button" className="project-conversation-list__new" aria-label={copy.newInProject(project.project_title)} title={copy.newConversation} onClick={() => onStart(project.task_id)}><PlusIcon size={15} /></button> : null}
        </div>
        {open ? <div className="project-conversation-list__children">
          <div className="project-conversation-list__resources">
            <Link to={`/research/${project.task_id}/workspace/materials`}>{copy.materials}</Link>
            <Link to={`/research/${project.task_id}/workspace/map`}>{copy.researchContext}</Link>
          </div>
          {items.map(renderConversation)}
          {!items.length ? <p>{copy.noConversations}</p> : null}
        </div> : null}
      </section>
    })}
    <section role="group" aria-label={copy.independentConversations}>
      <div className="project-conversation-list__independent-heading"><h3>{copy.independentConversations}</h3>
        {onStartIndependent ? <button type="button" className={`agent-conversation-history__new ${railIconButton}`} aria-label={copy.startNewConversation} title={copy.startNewConversation} onClick={onStartIndependent}><PlusIcon size={15} /></button> : null}
      </div>
      {groups.unassigned.map(renderConversation)}
      {!groups.unassigned.length ? <p>{copy.unassignedConversations}</p> : null}
    </section>
    {groups.unavailable.length ? <section role="group" aria-label={copy.projectUnavailable}>
      <h3>{copy.projectUnavailable}</h3>
      {groups.unavailable.map(renderConversation)}
    </section> : null}
  </div>
}
