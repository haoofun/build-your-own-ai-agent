import Anthropic from '@anthropic-ai/sdk'
import type {
  CallModel,
  ModelRequest,
  ModelResponse,
} from './model.js'

type Sleep = (
  delayMs: number,
  signal: AbortSignal,
) => Promise<void>

type RetryPolicy = {
  maxRetries?: number
  baseDelayMs?: number
  maxDelayMs?: number
  random?: () => number
  now?: () => number
  sleep?: Sleep
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}

function errorStatus(error: unknown): number | undefined {
  if (
    error !== null &&
    typeof error === 'object' &&
    'status' in error &&
    typeof error.status === 'number'
  ) {
    return error.status
  }

  return undefined
}

function errorHeaders(error: unknown): Headers | undefined {
  if (
    error !== null &&
    typeof error === 'object' &&
    'headers' in error &&
    error.headers instanceof Headers
  ) {
    return error.headers
  }

  return undefined
}

function isRetryable(error: unknown): boolean {
  if (error instanceof Anthropic.APIUserAbortError) {
    return false
  }

  if (error instanceof Anthropic.APIConnectionError) {
    return true
  }

  const status = errorStatus(error)

  return status === 408 ||
    status === 409 ||
    status === 429 ||
    (status !== undefined && status >= 500)
}

// An absurd server hint must not freeze an interactive CLI. Hints above this
// ceiling are treated as unusable and fall back to the local jittered delay.
const MAX_RETRY_AFTER_MS = 60_000

function retryAfterMs(error: unknown, now: () => number): number | undefined {
  const headers = errorHeaders(error)
  if (!headers) return undefined

  const milliseconds = headers.get('retry-after-ms')
  if (milliseconds !== null) {
    const parsed = Number(milliseconds)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed
    }
  }

  const retryAfter = headers.get('retry-after')
  if (retryAfter === null) return undefined

  const seconds = Number(retryAfter)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000
  }

  const date = Date.parse(retryAfter)
  if (Number.isNaN(date)) return undefined

  return Math.max(0, date - now())
}

export const abortableSleep: Sleep = async (delayMs, signal) => {
  signal.throwIfAborted()

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, delayMs)

    signal.addEventListener('abort', onAbort, {
      once: true,
    })

    function cleanup(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }

    function done(): void {
      cleanup()
      resolve()
    }

    function onAbort(): void {
      cleanup()
      reject(signal.reason)
    }
  })
}

export async function callModelWithRetry(callModel: CallModel, request: ModelRequest, policy: RetryPolicy = {}): Promise<ModelResponse> {
  const maxRetries = policy.maxRetries ?? 2
  const baseDelayMs = policy.baseDelayMs ?? 500
  const maxDelayMs = policy.maxDelayMs ?? 8_000
  const random = policy.random ?? Math.random
  const now = policy.now ?? Date.now
  const sleep = policy.sleep ?? abortableSleep
  let retries = 0

  while (true) {
    let sawDelta = false

    try {
      return await callModel({
        ...request,
        onTextDelta: (delta) => {
          sawDelta = true
          request.onTextDelta(delta)
        },
      })
    } catch (error) {
      if (
        request.signal.aborted ||
        sawDelta ||
        retries >= maxRetries ||
        !isRetryable(error)
      ) {
        throw error
      }

      retries += 1

      const exponential = Math.min(
        baseDelayMs * 2 ** (retries - 1),
        maxDelayMs,
      )
      const jittered = exponential * (
        0.75 + random() * 0.25
      )
      const serverDelayMs = retryAfterMs(error, now)
      const delayMs =
        serverDelayMs !== undefined &&
        serverDelayMs <= MAX_RETRY_AFTER_MS
          ? serverDelayMs
          : Math.round(jittered)

      request.onRetry?.({
        attempt: retries,
        delayMs,
        error: errorMessage(error),
      })

      await sleep(delayMs, request.signal)
    }
  }
}
