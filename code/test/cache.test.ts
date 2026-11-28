import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMessageParams,
  MODEL,
  type ModelRequest,
} from '../src/model.js'
import { buildSystemPrompt } from '../src/system.js'
import { modelUsage } from './test-fixtures.js'
import {
  addModelUsage,
  emptyUsage,
} from '../src/usage.js'

function request(): ModelRequest {
  return {
    messages: [{ role: 'user', content: 'inspect' }],
    tools: [{
      name: 'read_file',
      description: 'Read a file.',
      input_schema: { type: 'object' },
    }],
    system: buildSystemPrompt(),
    signal: new AbortController().signal,
    onTextDelta: () => {},
  }
}

test('places one explicit cache breakpoint on the stable system', () => {
  const params = buildMessageParams(request())
  const system = params.system

  assert.ok(Array.isArray(system))
  assert.equal(system.length, 1)
  assert.deepEqual(system[0]?.cache_control, {
    type: 'ephemeral',
    ttl: '5m',
  })
})

test('enables automatic caching for the growing message tail', () => {
  const params = buildMessageParams(request())

  assert.deepEqual(params.cache_control, {
    type: 'ephemeral',
    ttl: '5m',
  })
})

test('keeps the chapter 10 output budget and parallel tool policy', () => {
  const params = buildMessageParams(request())

  assert.equal(params.model, MODEL)
  assert.equal(params.max_tokens, 8192)
  assert.deepEqual(params.tool_choice, {
    type: 'auto',
    disable_parallel_tool_use: false,
  })
})

test('a summary request can omit tools and set a smaller output budget', () => {
  const params = buildMessageParams({
    ...request(), tools: [], maxTokens: 2_048,
  })
  assert.equal(params.max_tokens, 2_048)
  assert.deepEqual(params.tools, [])
  assert.equal(params.tool_choice, undefined)
})

test('keeps ordinary, cache read and cache creation usage separate', () => {
  const totals = emptyUsage()
  const usage = {
    ...modelUsage(10, 5),
    cache_read_input_tokens: 80,
    cache_creation_input_tokens: 20,
    cache_creation: {
      ephemeral_5m_input_tokens: 12,
      ephemeral_1h_input_tokens: 8,
    },
  }

  addModelUsage(totals, usage)

  assert.equal(totals.inputTokens, 10)
  assert.equal(totals.cacheReadInputTokens, 80)
  assert.equal(totals.cacheCreationInputTokens, 20)
  assert.equal(totals.cacheCreation5mInputTokens, 12)
  assert.equal(totals.cacheCreation1hInputTokens, 8)
  assert.equal(totals.outputTokens, 5)
})
