import { client } from './generated/client.gen'
import { notifySessionRejected } from './sessionEvents'

const runtimeOrigin =
  typeof window === 'undefined' ? 'http://127.0.0.1:5173' : window.location.origin
const baseUrl = import.meta.env.VITE_API_BASE_URL ?? runtimeOrigin
const browserFetch = (...args: [RequestInfo | URL, RequestInit?]) => globalThis.fetch(...args)

client.setConfig({
  baseUrl,
  credentials: 'include',
  fetch: browserFetch,
})

function observeSessionRejection(response: Response, signal?: AbortSignal): void {
  if (response.status === 401 && !signal?.aborted) notifySessionRejected()
}

client.interceptors.response.use((response, request) => {
  observeSessionRejection(response, request.signal)
  return response
})

export const apiClient = client

/** Share the SDK's HTTP settings and session check without consuming a streaming response. */
export async function openApiStream(url: string, init: Omit<RequestInit, 'credentials'>): Promise<Response> {
  const signal = init.signal ?? undefined
  signal?.throwIfAborted()
  const { credentials, fetch: dispatch = browserFetch } = client.getConfig()
  const response = await dispatch(client.buildUrl({ url }), { ...init, credentials })
  if (signal?.aborted) {
    // A custom transport may still return a response after cancellation.
    void response.body?.cancel(signal.reason).catch(() => undefined)
    signal.throwIfAborted()
  }
  observeSessionRejection(response, signal)
  return response
}
