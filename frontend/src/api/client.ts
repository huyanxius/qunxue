import { client } from './generated/client.gen'
import { notifySessionRejected } from './sessionEvents'

const runtimeOrigin =
  typeof window === 'undefined' ? 'http://127.0.0.1:5173' : window.location.origin
const baseUrl = import.meta.env.VITE_API_BASE_URL ?? runtimeOrigin

client.setConfig({
  baseUrl,
  credentials: 'include',
  fetch: (request) => globalThis.fetch(request),
})

export function observeSessionRejection(response: Response, signal?: AbortSignal): void {
  if (response.status === 401 && !signal?.aborted) notifySessionRejected()
}

client.interceptors.response.use((response, request) => {
  observeSessionRejection(response, request.signal)
  return response
})

export const apiClient = client
