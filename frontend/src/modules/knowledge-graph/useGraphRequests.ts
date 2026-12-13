import { useLayoutEffect, useState } from 'react'

// A layer's latest request may outlive a release, a center or the layer itself.
// Checking just the center ID misses A → B → A and closing/reopening a layer.
function createGraphRequests() {
  const requests = new Map<string, symbol>()

  async function run<T>(
    slot: string,
    load: (current: () => boolean) => Promise<T>,
    accept: (value: T) => void,
    fail: (error: unknown) => void,
  ) {
    if (requests.has(slot)) return
    const ticket = Symbol()
    requests.set(slot, ticket)
    const current = () => requests.get(slot) === ticket
    try {
      const result = await load(current)
      if (current()) accept(result)
    } catch (error) {
      if (current()) fail(error)
    } finally {
      if (current()) requests.delete(slot)
    }
  }

  return { run, clear: () => requests.clear() }
}

export function useGraphRequests(scope: string | object) {
  const [requests] = useState(createGraphRequests)
  useLayoutEffect(() => requests.clear, [requests, scope])
  return requests
}
