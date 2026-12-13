import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { searchKnowledgeGraphEntries } from './knowledgeGraphApi'
import type { KnowledgeGraphFocusEntry } from './types'
import { useGraphRequests } from './useGraphRequests'

type SearchState = {
  entries: readonly KnowledgeGraphFocusEntry[]
  cursor?: string
  searching: boolean
  open: boolean
  error?: unknown
}

const empty: SearchState = { entries: [], searching: false, open: false }

export function useGraphSearch(releaseId: string, query: string) {
  const requests = useGraphRequests(JSON.stringify([releaseId, query]))
  const generation = useRef(0)
  const [input, setInput] = useState(query)
  const [results, setResults] = useState(empty)

  useLayoutEffect(() => setInput(query), [query])
  useLayoutEffect(() => setResults(empty), [query, releaseId])

  const run = useCallback((cursor?: string) => {
    if (!releaseId || !query) return
    void requests.run('search', () => {
      generation.current += 1
      setResults((previous) => ({ ...previous, searching: true, error: undefined }))
      return searchKnowledgeGraphEntries({ releaseId, query, cursor })
    }, (page) => {
      setResults((previous) => ({
        entries: cursor ? [...previous.entries, ...page.entries] : page.entries,
        cursor: page.nextCursor,
        searching: false,
        open: true,
      }))
    }, (error) => setResults((previous) => ({ ...previous, searching: false, error })))
  }, [query, releaseId, requests])

  useEffect(() => { run() }, [run])

  // The results remain available until the chosen center is ready. A
  // subsequent search belongs to the user, not to that older navigation.
  const captureResults = useCallback(() => {
    const selectedFrom = generation.current
    return () => {
      if (generation.current !== selectedFrom) return
      requests.clear()
      setResults(empty)
    }
  }, [requests])

  return { ...results, input, setInput, captureResults, run }
}
