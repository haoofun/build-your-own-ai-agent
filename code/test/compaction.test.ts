import assert from 'node:assert/strict'
import test from 'node:test'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent, type AgentEvent } from '../src/agent.js'
import {
  assertCompactionReducedInput,
  assertValidMessages,
  buildCompactionDetails,
  compactMessages,
  compactionTrigger,
  findRecentCutIndex,
  isLegalCompactionCut,
  readRootTask,
  SUMMARY_INSTRUCTION,
} from '../src/compaction.js'
import type { ExecutionEnv } from '../src/env.js'
import { tools } from '../src/tools.js'
import { truncateToolCallResult } from '../src/context.js'
import { modelUsage, testSystem } from './test-fixtures.js'

const ROOT = 'Keep the API stable; report ROOT_NEEDLE verbatim.'
const TOOL_CALL: Anthropic.MessageParam = {
  role: 'assistant',
  content: [{
    type: 'tool_use', id: 'read-1', name: 'read_file', input: { path: 'src/a.ts' },
  }],
}
const TOOL_RESULT: Anthropic.MessageParam = {
  role: 'user',
  content: [{
    type: 'tool_result', tool_use_id: 'read-1', content: '1\tEARLY_EVIDENCE',
  }],
}
const history: Anthropic.MessageParam[] = [
  { role: 'user', content: ROOT },
  TOOL_CALL,
  TOOL_RESULT,
  { role: 'assistant', content: 'Continuing.' },
  { role: 'user', content: 'Newest instruction.' },
]

test('cut enumerator preserves whole tool round trips and thinking blocks', () => {
  assert.equal(isLegalCompactionCut(history, 2), false)
  assert.notEqual(findRecentCutIndex(history, 80), 2)
  const thinking: Anthropic.MessageParam[] = [
    { role: 'assistant', content: [
      { type: 'text', text: 'opaque content stays together' },
      { type: 'tool_use', id: 't', name: 'read_file', input: {} },
    ] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 't', content: 'done' },
    ] },
  ]
  assert.equal(findRecentCutIndex(thinking, 1), 2)
  assertValidMessages(thinking)
  assert.throws(() => assertValidMessages([thinking[1]!]), /Orphan/)
  assert.throws(() => assertValidMessages([thinking[0]!]), /Unpaired/)
})

test('extracts only settled tool facts and bounds them', () => {
  assert.deepEqual(buildCompactionDetails(history), {
    settledToolCalls: [{
      tool: 'read_file',
      input: '{"path":"src/a.ts"}',
      result: '1\tEARLY_EVIDENCE',
      isError: false,
    }],
  })
})

test('omits the root task and tools from summary, then pins both needles', async () => {
  const pinned: Anthropic.MessageParam[] = [{
    role: 'user',
    content: [{ type: 'text', text: '<project-instructions>current</project-instructions>' }],
  }]
  let billed = 0
  const compacted = await compactMessages({
    messages: history,
    rootTask: ROOT,
    rootTaskIndex: 0,
    keepRecentTokens: 1,
    signal: new AbortController().signal,
    system: testSystem(),
    pinned,
    onUsageDelta: (usage) => { billed += usage.inputTokens },
    callModel: async (request) => {
      assert.deepEqual(request.tools, [])
      assert.deepEqual(request.system, testSystem())
      assert.equal(request.maxTokens, 2_048)
      assert.deepEqual(request.messages.at(-1), {
        role: 'user', content: SUMMARY_INSTRUCTION,
      })
      assert.equal(request.messages[0]?.role, 'user')
      assert.doesNotMatch(JSON.stringify(request.messages), /ROOT_NEEDLE/)
      return {
        content: [{ type: 'text', text: 'Read src/a.ts and continue.' }],
        stop_reason: 'end_turn',
        usage: modelUsage(10, 5),
      }
    },
  })
  assert.equal(billed, 10)
  assert.deepEqual(compacted.messages[compacted.rootTaskIndex], {
    role: 'user', content: ROOT,
  })
  assert.equal(compacted.messages.filter((m) => readRootTask(m) === ROOT).length, 1)
  assert.match(JSON.stringify(compacted.messages), /EARLY_EVIDENCE/)
  assert.match(JSON.stringify(compacted.messages), /project-instructions/)
  assertValidMessages(compacted.messages)
})

test('prior deterministic facts survive a second compaction', async () => {
  const common = {
    rootTask: ROOT,
    keepRecentTokens: 1,
    signal: new AbortController().signal,
    system: testSystem(),
    pinned: [] as Anthropic.MessageParam[],
    onUsageDelta: () => {},
    callModel: async () => ({
      content: [{ type: 'text' as const, text: 'Short summary.' }],
      stop_reason: 'end_turn' as const,
      usage: modelUsage(1, 1),
    }),
  }
  const first = await compactMessages({
    ...common, messages: history, rootTaskIndex: 0,
  })
  const second = await compactMessages({
    ...common,
    messages: [
      ...first.messages,
      { role: 'assistant', content: 'More progress'.repeat(100) },
      { role: 'user', content: 'Finish.' },
    ],
    rootTaskIndex: first.rootTaskIndex,
  })
  assert.match(JSON.stringify(second.details), /EARLY_EVIDENCE/)
  assert.equal(second.messages.filter((m) => readRootTask(m) === ROOT).length, 1)
})

for (const stopReason of ['max_tokens', 'refusal', 'tool_use', null] as const) {
  test(`rejects ${stopReason} summary while billing its usage`, async () => {
    let billed = 0
    await assert.rejects(compactMessages({
      messages: history,
      rootTask: ROOT,
      rootTaskIndex: 0,
      keepRecentTokens: 1,
      signal: new AbortController().signal,
      system: testSystem(),
      pinned: [],
      onUsageDelta: (usage) => { billed += usage.inputTokens },
      callModel: async () => ({
        content: [{ type: 'text', text: 'partial' }],
        stop_reason: stopReason,
        usage: modelUsage(7, 2),
      }),
    }), /summary was incomplete/)
    assert.equal(billed, 7)
  })
}

test('rejects empty and verbatim-task summaries', async () => {
  for (const answer of ['', ROOT]) {
    await assert.rejects(compactMessages({
      messages: history,
      rootTask: ROOT,
      rootTaskIndex: 0,
      keepRecentTokens: 1,
      signal: new AbortController().signal,
      system: testSystem(),
      pinned: [],
      onUsageDelta: () => {},
      callModel: async () => ({
        content: [{ type: 'text', text: answer }],
        stop_reason: 'end_turn',
        usage: modelUsage(),
      }),
    }), /empty|repeated/)
  }
})

test('watermark demands real reduction and a post-summary gap', () => {
  assert.equal(compactionTrigger({
    contextWindow: 1_000, reserveTokens: 100, keepRecentTokens: 100,
  }), 900)
  assert.throws(() => assertCompactionReducedInput(950, 950, 900), /did not reduce/)
  assert.throws(() => assertCompactionReducedInput(950, 901, 900), /above trigger/)
  assert.throws(() => compactionTrigger({
    contextWindow: 1_000, reserveTokens: 100, keepRecentTokens: 900,
  }), /gap/)
})

test('runAgent retains the old history when the summary floor is too high', async () => {
  const original = [
    { role: 'user' as const, content: 'old task' },
    { role: 'assistant' as const, content: 'old answer' },
    { role: 'user' as const, content: ROOT },
  ]
  let modelCalls = 0
  const result = await runAgent({
    messages: original,
    rootTask: ROOT,
    system: testSystem(),
    tools: [],
    env: {} as ExecutionEnv,
    signal: new AbortController().signal,
    afterToolCall: async (_context, value) => value,
    compaction: { contextWindow: 1_000, reserveTokens: 100, keepRecentTokens: 10 },
    readPinned: async () => [],
    countInputTokens: async () => modelCalls === 0 ? 950 : 920,
    callModel: async () => {
      modelCalls += 1
      return {
        content: [{ type: 'text', text: 'summary' }],
        stop_reason: 'end_turn',
        usage: modelUsage(11, 3),
      }
    },
  })
  assert.equal(modelCalls, 1)
  assert.equal(result.reason, 'failed')
  if (result.reason === 'failed') assert.equal(result.error.code, 'COMPACTION_FAILED')
  assert.deepEqual(result.messages, original)
  assert.equal(result.usageDelta.inputTokens, 11)
})

test('real loop rechecks the compacted request and continues with one root', async () => {
  const input: Anthropic.MessageParam[] = [
    { role: 'user', content: 'old task' },
    { role: 'assistant', content: 'old answer' },
    { role: 'user', content: ROOT },
  ]
  const events: AgentEvent[] = []
  let modelCalls = 0
  const result = await runAgent({
    messages: input,
    rootTask: ROOT,
    system: testSystem(),
    tools: [],
    env: {} as ExecutionEnv,
    signal: new AbortController().signal,
    afterToolCall: async (_context, value) => value,
    compaction: { contextWindow: 1_000, reserveTokens: 100, keepRecentTokens: 10 },
    readPinned: async () => [{ role: 'user', content: [{ type: 'text', text: 'current project' }] }],
    countInputTokens: async ({ messages }) =>
      messages[0]?.content === 'Restore this compacted session context before continuing.'
        ? 100 : 950,
    onEvent: (event) => events.push(event),
    callModel: async (request) => {
      modelCalls += 1
      if (modelCalls === 1) {
        assert.deepEqual(request.tools, [])
        return { content: [{ type: 'text', text: 'summary' }], stop_reason: 'end_turn', usage: modelUsage(7, 2) }
      }
      assert.match(JSON.stringify(request.messages), /current project/)
      return { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: modelUsage(13, 3) }
    },
  })
  assert.equal(result.reason, 'done')
  assert.equal(modelCalls, 2)
  assert.equal(result.usageDelta.inputTokens, 20)
  assert.equal(result.messages.filter((m) => readRootTask(m) === ROOT).length, 1)
  assert.equal(events.filter((event) => event.type === 'compaction_end').length, 1)
})

test('a tool result survives as a fact after an in-run compaction', async () => {
  const input: Anthropic.MessageParam[] = [{ role: 'user', content: ROOT }]
  const readTool = tools.find((tool) => tool.definition.name === 'read_file')!
  const env: ExecutionEnv = {
    cwd: '/repo',
    absolutePath: (filePath: string) => `/repo/${filePath}`,
    readFile: async () => 'EARLY_EVIDENCE',
    writeFile: async () => { throw new Error('unexpected write') },
    listFiles: async () => { throw new Error('unexpected list') },
    exec: async () => { throw new Error('unexpected exec') },
    execFile: async () => { throw new Error('unexpected execFile') },
  }
  let calls = 0
  const result = await runAgent({
    messages: input,
    rootTask: ROOT,
    system: testSystem(),
    tools: [readTool],
    env,
    signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
    compaction: { contextWindow: 1_000, reserveTokens: 100, keepRecentTokens: 1 },
    readPinned: async () => [],
    countInputTokens: async ({ messages }) =>
      messages[0]?.content === 'Restore this compacted session context before continuing.'
        ? 100 : messages.length > 1 ? 950 : 100,
    callModel: async (request) => {
      calls += 1
      if (calls === 1) {
        return {
          content: [{ type: 'tool_use', id: 'read-1', name: 'read_file', input: { path: 'src/a.ts' } }],
          stop_reason: 'tool_use', usage: modelUsage(3, 2),
        }
      }
      if (calls === 2) {
        assert.deepEqual(request.tools, [])
        assert.doesNotMatch(JSON.stringify(request.messages), /ROOT_NEEDLE/)
        return {
          content: [{ type: 'text', text: 'The file was read.' }],
          stop_reason: 'end_turn',
          usage: {
            ...modelUsage(7, 2),
            cache_read_input_tokens: 5,
            cache_creation_input_tokens: 10,
            cache_creation: {
              ephemeral_5m_input_tokens: 10,
              ephemeral_1h_input_tokens: 0,
            },
          },
        }
      }
      assert.match(JSON.stringify(request.messages), /ROOT_NEEDLE/)
      assert.match(JSON.stringify(request.messages), /EARLY_EVIDENCE/)
      return {
        content: [{ type: 'text', text: 'ROOT_NEEDLE and EARLY_EVIDENCE confirmed.' }],
        stop_reason: 'end_turn', usage: modelUsage(13, 3),
      }
    },
  })
  assert.equal(result.reason, 'done')
  assert.equal(calls, 3)
  assert.equal(result.usageDelta.inputTokens, 23)
  assert.equal(result.usageDelta.cacheReadInputTokens, 5)
  assert.equal(result.usageDelta.cacheCreationInputTokens, 10)
  assert.equal(result.usageDelta.cacheCreation5mInputTokens, 10)
  assert.equal(result.messages.filter((message) => readRootTask(message) === ROOT).length, 1)
  assertValidMessages(result.messages)
})
