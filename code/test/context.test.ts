import assert from 'node:assert/strict'
import test from 'node:test'
import { truncateToolResult } from '../src/context.js'
import {
  addModelUsage,
  emptyUsage,
  estimateCostUsd,
  mergeUsage,
  observedInputTokens,
} from '../src/usage.js'
import { modelUsage } from './test-fixtures.js'

test('bounds a hundred-thousand-line output and reports exact omitted counts', () => {
  const content = ['HEAD_NEEDLE', ...Array.from(
    { length: 100_000 }, (_, i) => `line ${i}`,
  ), 'TAIL_NEEDLE'].join('\n')
  const truncated = truncateToolResult(content)
  assert.match(truncated, /^HEAD_NEEDLE/)
  assert.match(truncated, /TAIL_NEEDLE$/)
  assert.ok(truncated.length <= 20_000)
  const match = /\n\n\[tool output truncated: omitted (\d+) characters and (\d+) line breaks\]\n\n/.exec(truncated)
  assert.ok(match)
  const head = truncated.slice(0, match.index)
  const tail = truncated.slice(match.index + match[0].length)
  const omitted = content.slice(head.length, content.length - tail.length)
  assert.equal(Number(match[1]), omitted.length)
  assert.equal(Number(match[2]), omitted.match(/\n/g)?.length ?? 0)
  assert.equal(head + omitted + tail, content)
})

test('preserves small output and enforces the minimum truncation budget', () => {
  assert.equal(truncateToolResult('small', 200), 'small')
  assert.equal(truncateToolResult('x'.repeat(200), 200), 'x'.repeat(200))
  assert.ok(truncateToolResult('x'.repeat(201), 200).length <= 200)
  assert.throws(() => truncateToolResult('x'.repeat(300), 199), /at least 200/)
})

test('cuts between Unicode code points when abbreviated for a tool preview', () => {
  const content = 'x'.repeat(23) + '😀'.repeat(100) + 'x'.repeat(15)
  const preview = truncateToolResult(content, 200)
  assert.doesNotMatch(preview, /[\uD800-\uDFFF]/u)
  assert.ok(preview.length <= 200)
})

test('keeps cumulative usage separate from input watermarks and prices TTL buckets once', () => {
  const usage = {
    ...modelUsage(10, 5),
    cache_read_input_tokens: 80,
    cache_creation_input_tokens: 20,
    cache_creation: {
      ephemeral_5m_input_tokens: 12,
      ephemeral_1h_input_tokens: 8,
    },
  }
  const ledger = emptyUsage()
  addModelUsage(ledger, usage)
  addModelUsage(ledger, usage)
  assert.equal(observedInputTokens(usage), 110)
  assert.deepEqual(ledger, {
    inputTokens: 20, outputTokens: 10, cacheReadInputTokens: 160,
    cacheCreationInputTokens: 40, cacheCreation5mInputTokens: 24,
    cacheCreation1hInputTokens: 16,
  })
  assert.ok(Math.abs(estimateCostUsd(ledger) - 0.000148) < 1e-12)
  const merged = mergeUsage(ledger, ledger)
  assert.equal(merged.inputTokens, 40)
  assert.equal(ledger.inputTokens, 20)
  assert.equal(emptyUsage().inputTokens, 0)
  assert.equal(estimateCostUsd({ ...emptyUsage(), cacheCreationInputTokens: 100 }), 0.000125)
})
