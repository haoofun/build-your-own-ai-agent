import assert from 'node:assert/strict'
import test from 'node:test'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent } from '../src/agent.js'
import { assertValidMessages, readRootTask } from '../src/compaction.js'
import { truncateToolResult } from '../src/context.js'
import type { ExecutionEnv } from '../src/env.js'
import {
  appendSessionSnapshot,
  createSessionState,
  loadSessionSnapshot,
} from '../src/session.js'
import { modelUsage, testSystem } from './test-fixtures.js'
import type { Tool } from '../src/tools.js'
import { mergeUsage } from '../src/usage.js'

const ROOT = 'Keep BLUE_ORBIT in the final answer.'
const CONTINUATION = 'Finish the task. Keep BLUE_ORBIT in the final answer.'
const EARLY = 'EARLY_TOOL_NEEDLE_731'

test('a tool fact and root task survive compaction, save, and tail recovery', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-part3-'))
  const file = path.join(directory, 'session.jsonl')
  const signal = new AbortController().signal
  const tool: Tool = {
    definition: {
      name: 'fixture_read',
      description: 'Return the fixed early evidence.',
      input_schema: { type: 'object' },
    },
    prepare: () => ({
      execute: () => ({
        content: `${EARLY}\n${'x'.repeat(30_000)}\nTAIL`,
        isError: false,
      }),
    }),
  }
  try {
    let firstCall = 0
    const first = await runAgent({
      messages: [{ role: 'user', content: ROOT }],
      system: testSystem(),
      tools: [tool],
      env: {} as ExecutionEnv,
      signal,
      countInputTokens: async () => 100,
      afterToolCall: async (_context, result) => ({
        ...result,
        content: truncateToolResult(result.content, 2_000),
      }),
      callModel: async () => {
        firstCall += 1
        return firstCall === 1
          ? {
              content: [{ type: 'tool_use' as const, id: 'early-1', name: 'fixture_read', input: {} }],
              stop_reason: 'tool_use' as const,
              usage: modelUsage(10, 1),
            }
          : {
              content: [{ type: 'text' as const, text: 'Continue later.' }],
              stop_reason: 'end_turn' as const,
              usage: modelUsage(20, 2),
            }
      },
    })
    assert.equal(first.reason, 'done')
    assert.equal(firstCall, 2)
    assert.match(JSON.stringify(first.messages), /tool output truncated/)

    const state = createSessionState()
    state.messages = first.messages
    state.usageTotals = mergeUsage(state.usageTotals, first.usageDelta)
    await appendSessionSnapshot(file, directory, state)
    const reopened = await loadSessionSnapshot(file, directory)
    assert.deepEqual(reopened.snapshot.state, state)

    let summaryCalls = 0
    let mainCalls = 0
    const second = await runAgent({
      messages: [
        ...reopened.snapshot.state.messages,
        { role: 'user', content: CONTINUATION },
      ] as Anthropic.MessageParam[],
      rootTask: CONTINUATION,
      system: testSystem(),
      tools: [tool],
      env: {} as ExecutionEnv,
      signal,
      countInputTokens: async (request) =>
        JSON.stringify(request.messages).includes('BYOAA_COMPACTION') ? 150 : 900,
      afterToolCall: async (_context, result) => result,
      compaction: {
        contextWindow: 1_000,
        reserveTokens: 200,
        keepRecentTokens: 1,
      },
      readPinned: async () => [],
      callModel: async (request) => {
        if (request.tools.length === 0) {
          summaryCalls += 1
          return {
            content: [{ type: 'text', text: 'Continue the earlier investigation.' }],
            stop_reason: 'end_turn',
            usage: modelUsage(7, 1),
          }
        }
        mainCalls += 1
        assert.equal(request.messages.filter((message) => readRootTask(message) === CONTINUATION).length, 1)
        assert.match(JSON.stringify(request.messages), new RegExp(EARLY))
        return {
          content: [{ type: 'text', text: `BLUE_ORBIT; evidence=${EARLY}` }],
          stop_reason: 'end_turn',
          usage: modelUsage(30, 3),
        }
      },
    })
    assert.equal(second.reason, 'done')
    assert.equal(summaryCalls, 1)
    assert.equal(mainCalls, 1)
    assertValidMessages(second.messages)

    const next = {
      messages: second.messages,
      usageTotals: mergeUsage(reopened.snapshot.state.usageTotals, second.usageDelta),
      todos: reopened.snapshot.state.todos,
      planMode: reopened.snapshot.state.planMode,
      skills: reopened.snapshot.state.skills,
    }
    await appendSessionSnapshot(file, directory, next)
    await appendFile(file, '{"version":1,"state":', 'utf8')
    const recovered = await loadSessionSnapshot(file, directory)
    assert.match(recovered.warning ?? '', /incomplete final/)
    assert.deepEqual(recovered.snapshot.state, next)
    assert.equal(recovered.snapshot.state.usageTotals.inputTokens, 67)
    assert.match(JSON.stringify(recovered.snapshot.state.messages.at(-1)), /BLUE_ORBIT/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
