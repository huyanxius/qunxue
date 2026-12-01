import type { M4Workspace } from './M4TheoryJudgment'

export type M4FailureCode = 'catalog_not_ready' | 'network' | 'model_failed' | 'draft_conflict' | 'conflict' | 'not_found' | 'unknown'

export class M4TheoryJudgmentFailure extends Error {
  readonly code: M4FailureCode
  readonly context?: { readonly workspace?: M4Workspace }

  constructor(code: M4FailureCode, message: string, context?: { readonly workspace?: M4Workspace }) {
    super(message)
    this.name = 'M4TheoryJudgmentFailure'
    this.code = code
    this.context = context
  }
}
