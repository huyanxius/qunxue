export class ApiRequestError extends Error {
  readonly status?: number
  /** Raw Retry-After value, when supplied; it does not schedule a retry. */
  readonly retryAfter?: string

  constructor(
    message: string,
    status?: number,
    options?: { retryAfter?: string },
  ) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    if (options?.retryAfter !== undefined) this.retryAfter = options.retryAfter
  }
}
