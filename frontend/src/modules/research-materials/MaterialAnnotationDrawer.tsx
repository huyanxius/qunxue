import { XIcon } from '@phosphor-icons/react'

import { useAppLocale } from '../../i18n/appLocale'
import { workspaceControls } from '../../ui/workspaceControls'
import { getMaterialWorkspaceCopy } from './materialWorkspaceCopy'
import { formatMaterialLocator } from './researchMaterialsModel'
import type { ResearchMaterialSelectionDraft } from './researchMaterialSelection'
import './material-workspace-layout.css'

const KIND_OPTIONS = ['descriptive', 'researcher_reflection'] as const
type AnnotationKind = typeof KIND_OPTIONS[number]

type MaterialAnnotationDrawerProps = {
  readonly draft: ResearchMaterialSelectionDraft
  readonly kind: AnnotationKind
  readonly note: string
  readonly reflection: string
  readonly caseLabel: string
  readonly observedAt: string
  readonly saving: boolean
  readonly onKindChange: (kind: AnnotationKind) => void
  readonly onNoteChange: (value: string) => void
  readonly onReflectionChange: (value: string) => void
  readonly onCaseLabelChange: (value: string) => void
  readonly onObservedAtChange: (value: string) => void
  readonly onCancel: () => void
  readonly onSave: () => void
}

/**
 * 片段标记抽屉：把划中的一句原文变成一条证据。
 *
 * 字段顺序照研究者的思路排——先看清引了什么，再定这是描述还是反思，然后写，最后补背景。
 * 反思两种类型下都留着：描述性材料也允许附一句反思，只是不强制；标反思却不写反思才是没写完。
 * 抽屉从右侧滑出而不是接在正文下面：正文接一段表单会把阅读位置整个推走，回头找不到自己
 * 划的是哪句。抽屉会盖住部分正文，所以引文和定位符原样留在抽屉头部。
 */
export function MaterialAnnotationDrawer({
  draft,
  kind,
  note,
  reflection,
  caseLabel,
  observedAt,
  saving,
  onKindChange,
  onNoteChange,
  onReflectionChange,
  onCaseLabelChange,
  onObservedAtChange,
  onCancel,
  onSave,
}: MaterialAnnotationDrawerProps) {
  const { locale } = useAppLocale()
  const { annotation: copy } = getMaterialWorkspaceCopy(locale)
  const reflectionRequired = kind === 'researcher_reflection'
  const canSave = Boolean(note.trim()) && (!reflectionRequired || Boolean(reflection.trim())) && !saving

  return (
    <aside className="qx-annotation" role="region" aria-label={copy.region}>
      <header className="qx-annotation__head">
        <div>
          <span className="qx-eyebrow">{copy.selected}</span>
          <p className="qx-annotation__quote">{draft.quote}</p>
          <small className="qx-annotation__locator">{formatMaterialLocator(draft.locator, locale)}</small>
        </div>
        <button type="button" className="qx-icon-button" aria-label={copy.close} onClick={onCancel}>
          <XIcon size={15} aria-hidden="true" />
        </button>
      </header>

      <div className="qx-annotation__body">
        <div className="qx-field">
          <span className="qx-field__label" id="annotation-kind-label">{copy.kind}</span>
          <div className="qx-segmented" role="radiogroup" aria-labelledby="annotation-kind-label">
            {KIND_OPTIONS.map((option) => (
              <button
                type="button"
                key={option}
                role="radio"
                aria-checked={kind === option}
                className={kind === option ? 'is-active' : undefined}
                onClick={() => onKindChange(option)}
              >
                <strong>{copy[option].label}</strong>
                <small>{copy[option].hint}</small>
              </button>
            ))}
          </div>
        </div>

        <label className="qx-field">
          <span className="qx-field__label">{copy.description}</span>
          <textarea
            className={workspaceControls.nativeField}
            aria-label={copy.description}
            value={note}
            rows={3}
            placeholder={copy.descriptionHint}
            onChange={(event) => onNoteChange(event.target.value)}
          />
        </label>

        <label className="qx-field">
          <span className="qx-field__label">
            {copy.reflection}
            <small>{reflectionRequired ? copy.required : copy.optional}</small>
          </span>
          <textarea
            className={workspaceControls.nativeField}
            aria-label={copy.reflection}
            value={reflection}
            rows={2}
            placeholder={copy.reflectionHint}
            onChange={(event) => onReflectionChange(event.target.value)}
          />
        </label>

        <div className="qx-field">
          <span className="qx-field__label">{copy.context}<small>{copy.optional}</small></span>
          <div className="qx-annotation__context">
            <label>
              <span>{copy.caseLabel}</span>
              <input className={workspaceControls.nativeField} aria-label={copy.caseLabel} value={caseLabel} placeholder={copy.caseHint} onChange={(event) => onCaseLabelChange(event.target.value)} />
            </label>
            <label>
              <span>{copy.time}</span>
              <input className={workspaceControls.nativeField} aria-label={copy.time} value={observedAt} placeholder={copy.timeHint} onChange={(event) => onObservedAtChange(event.target.value)} />
            </label>
          </div>
        </div>
      </div>

      <footer className="qx-annotation__foot">
        <button type="button" className={workspaceControls.action} onClick={onCancel}>{copy.cancel}</button>
        <button type="button" className={workspaceControls.primaryAction} disabled={!canSave} onClick={onSave}>
          {saving ? copy.saving : copy.save}
        </button>
      </footer>
    </aside>
  )
}

export type { AnnotationKind }
