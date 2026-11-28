import {
  modelUsage,
  testSystem,
} from './test-fixtures.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  CallModel,
  ModelRequest,
  ModelResponse,
  ModelRetry,
} from '../src/model.js'
import {
  abortableSleep,
  callModelWithRetry,
} from '../src/retry.js'

const RESPONSE: ModelResponse = {
  content: [{ type: 'text', text: 'ok' }],
  stop_reason: 'end_turn',
  usage: modelUsage(1, 1),
}

function request(
  onRetry?: (retry: ModelRetry) => void,
): ModelRequest {
  return {
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    system: testSystem(),
    signal: new AbortController().signal,
    onTextDelta: () => {},
    onRetry,
  }
}

function rateLimitError(retryAfter = '2'): Error {
  return Object.assign(
    new Error('rate limited'),
    {
      status: 429,
      headers: new Headers({
        'retry-after': retryAfter,
      }),
    },
  )
}

test('retries a 429 before the first delta using Retry-After', async () => {
  let calls = 0
  const delays: number[] = []
  const notices: ModelRetry[] = []
  const base: CallModel = async () => {
    calls += 1
    if (calls === 1) throw rateLimitError()
    return RESPONSE
  }
  const result = await callModelWithRetry(
    base,
    request((notice) => notices.push(notice)),
    {
      sleep: async (delayMs) => {
        delays.push(delayMs)
      },
    },
  )

  assert.equal(result, RESPONSE)
  assert.equal(calls, 2)
  assert.deepEqual(delays, [2_000])
  assert.deepEqual(
    notices.map((notice) => notice.attempt),
    [1],
  )
})

test('falls back to local backoff when Retry-After is excessive', async () => {
  let calls = 0
  const delays: number[] = []
  const base: CallModel = async () => {
    calls += 1
    if (calls === 1) throw rateLimitError('3600')
    return RESPONSE
  }

  await callModelWithRetry(base, request(), {
    random: () => 0,
    sleep: async (delayMs) => {
      delays.push(delayMs)
    },
  })

  assert.equal(calls, 2)
  assert.deepEqual(delays, [375])
})

test('does not retry after a text delta has been emitted', async () => {
  let calls = 0
  let sleeps = 0
  const deltas: string[] = []
  const base: CallModel = async (request) => {
    calls += 1
    request.onTextDelta('partial')
    throw rateLimitError()
  }
  const modelRequest = request()
  modelRequest.onTextDelta = (delta) => deltas.push(delta)

  await assert.rejects(
    callModelWithRetry(base, modelRequest, {
      sleep: async () => {
        sleeps += 1
      },
    }),
    /rate limited/,
  )

  assert.equal(calls, 1)
  assert.equal(sleeps, 0)
  assert.deepEqual(deltas, ['partial'])
})

test('retry backoff sleep is abortable', async () => {
  const controller = new AbortController()
  const sleeping = abortableSleep(
    60_000,
    controller.signal,
  )

  controller.abort(new Error('cancelled'))

  await assert.rejects(sleeping, /cancelled/)
})
