import {
  knowledgeQueryKey,
  type KnowledgeUrlState,
} from './urlState'

interface StorageAdapter {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function knowledgeListContextKey(state: KnowledgeUrlState) {
  return `qunxue:knowledge-scroll:${knowledgeQueryKey(state)}`
}

export function saveKnowledgeListScroll(
  state: KnowledgeUrlState,
  scrollY: number,
  storage?: StorageAdapter,
): void {
  if (!Number.isFinite(scrollY) || scrollY < 0) return

  try {
    const target = storage ?? window.sessionStorage
    target.setItem(
      knowledgeListContextKey(state),
      String(Math.round(scrollY)),
    )
  } catch {
    // 存储不可访问或配额已满时，不影响知识库浏览。
  }
}

export function readKnowledgeListScroll(
  state: KnowledgeUrlState,
  storage?: StorageAdapter,
): number | undefined {
  try {
    const target = storage ?? window.sessionStorage
    const value = target.getItem(knowledgeListContextKey(state))

    if (value === null || value.trim() === '') return undefined

    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}
