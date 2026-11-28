import assert from 'node:assert/strict'
import test from 'node:test'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent, type AgentEvent } from '../src/agent.js'
import { buildCompactionDetails } from '../src/compaction.js'
import { truncateToolCallResult } from '../src/context.js'
import { createNodeEnv, type ExecutionEnv } from '../src/env.js'
import type { CallModel } from '../src/model.js'
import { createExplorerTool } from '../src/task.js'
import { tools } from '../src/tools.js'
import { modelUsage, testSystem } from './test-fixtures.js'

const handoff = {
  objective: 'Find the session loader',
  scope: 'code/src',
  known_facts: 'Session snapshots are JSONL',
  evidence_required: 'File and line numbers',
  non_goals: 'Do not change files',
}

function toolUse(id: string, name: string, input: unknown): Anthropic.ToolUseBlockParam {
  return { type: 'tool_use', id, name, input }
}

const env: ExecutionEnv = {
  cwd: '/workspace',
  absolutePath: (name) => `/workspace/${name}`,
  readFile: async () => 'export function loadSessionSnapshot() {}',
  writeFile: async () => { throw new Error('child must not write') },
  listFiles: async () => [],
  exec: async () => { throw new Error('child must not run bash') },
  execFile: async () => ({ code: 0, stdout: 'code/src/session.ts:1:export function loadSessionSnapshot', stderr: '' }),
}

test('explorer has fresh messages, only Read/Grep, and no parent tool pairs', async () => {
  const seen: { role: string; tools: string[]; messages: Anthropic.MessageParam[] }[] = []
  const events: AgentEvent[] = []
  let parentCalls = 0
  let childCalls = 0
  const callModel: CallModel = async (request) => {
    const names = request.tools.map((tool) => tool.name)
    seen.push({ role: names.includes('task') ? 'parent' : 'child', tools: names, messages: [...request.messages] })
    if (names.includes('task')) {
      parentCalls += 1
      return parentCalls === 1
        ? { stop_reason: 'tool_use', content: [toolUse('task-1', 'task', handoff)], usage: modelUsage(11, 3) }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I will verify the report.' }], usage: modelUsage(13, 4) }
    }
    childCalls += 1
    assert.deepEqual(names, ['read_file', 'grep'])
    assert.deepEqual(request.system[0]?.text.includes('read-only repository explorer'), true)
    assert.equal(request.messages[0]?.role, 'user')
    assert.match(String(request.messages[0]?.content), /known_facts/)
    if (childCalls === 1) return {
      stop_reason: 'tool_use', content: [toolUse('grep-1', 'grep', { pattern: 'loadSessionSnapshot', path: 'code/src' })],
      usage: modelUsage(20, 5),
    }
    if (childCalls === 2) return {
      stop_reason: 'tool_use', content: [toolUse('read-1', 'read_file', { path: 'code/src/session.ts' })],
      usage: modelUsage(30, 6),
    }
    return {
      stop_reason: 'end_turn', content: [{ type: 'text', text: 'Loader: code/src/session.ts:1 (found by grep and read_file).' }],
      usage: modelUsage(40, 7),
    }
  }

  const result = await runAgent({
    messages: [{ role: 'user', content: 'Find loader, then verify' }],
    system: testSystem('parent system'),
    callModel,
    countInputTokens: async () => 10,
    tools: [...tools, createExplorerTool(callModel, async () => 10)],
    env,
    signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
    beforeToolCall: async () => ({ action: 'continue' }),
    onEvent: (event) => events.push(event),
  })

  assert.equal(result.reason, 'done')
  assert.equal(parentCalls, 2)
  assert.equal(childCalls, 3)
  assert.equal(result.messages.length, 4)
  assert.equal(result.usageDelta.inputTokens, 24)
  const childRequests = seen.filter((request) => request.role === 'child')
  assert.deepEqual(childRequests.map((request) => request.messages.length), [1, 3, 5])
  assert.equal(events.filter((event) => event.type === 'tool_start').length, 1)
  const resultBlock = (result.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
  assert.match(String(resultBlock?.content), /Unverified explorer report/)
  assert.match(String(resultBlock?.content), /code\/src\/session\.ts:1/)
  assert.match(String(resultBlock?.content), /excluded from parent \/cost/)
  assert.match(String(resultBlock?.content), /"inputTokens":90/)
  assert.doesNotMatch(JSON.stringify(result.messages), /grep-1|read-1/)
})

test('scripted parent delegates a real repository grep without importing child tool history', async () => {
  let parentCalls = 0
  let childCalls = 0
  const callModel: CallModel = async (request) => {
    if (request.tools.some((tool) => tool.name === 'task')) {
      parentCalls += 1
      return parentCalls === 1
        ? { stop_reason: 'tool_use', content: [toolUse('task-1', 'task', {
            ...handoff, objective: 'Locate parseSessionState in this repository', scope: '.',
          })], usage: modelUsage(1, 1) }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Report received.' }], usage: modelUsage(1, 1) }
    }
    childCalls += 1
    if (childCalls === 1) return {
      stop_reason: 'tool_use',
      content: [toolUse('grep-1', 'grep', { pattern: 'export function parseSessionState', path: '.' })],
      usage: modelUsage(1, 1),
    }
    const grepResult = (request.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
    assert.match(String(grepResult?.content), /src\/session\.ts:[0-9]+:export function parseSessionState/)
    return {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: `Found ${String(grepResult?.content).trim()}` }],
      usage: modelUsage(1, 1),
    }
  }
  const result = await runAgent({
    messages: [{ role: 'user', content: 'Locate the session parser' }],
    system: testSystem(), callModel, countInputTokens: async () => 1,
    tools: [createExplorerTool(callModel, async () => 1)],
    env: createNodeEnv(process.cwd()), signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
  })
  assert.equal(result.reason, 'done')
  assert.equal(childCalls, 2)
  assert.equal(result.messages.length, 4)
  assert.doesNotMatch(JSON.stringify(result.messages), /"id":"grep-1"/)
  assert.deepEqual(buildCompactionDetails(result.messages).settledToolCalls, [])
})

test('explorer cannot execute write tools and stops after six turns', async () => {
  let childCalls = 0
  const callModel: CallModel = async (request) => {
    if (request.tools.some((tool) => tool.name === 'task')) {
      return { stop_reason: 'tool_use', content: [toolUse('task-1', 'task', handoff)], usage: modelUsage(1, 1) }
    }
    childCalls += 1
    return {
      stop_reason: 'tool_use',
      content: [toolUse(`write-${childCalls}`, 'write_file', { path: `bad-${childCalls}`, content: 'bad' })],
      usage: modelUsage(2, 1),
    }
  }
  const result = await runAgent({
    messages: [{ role: 'user', content: 'investigate' }], system: testSystem(),
    callModel, countInputTokens: async () => 1,
    tools: [createExplorerTool(callModel, async () => 1)], env,
    signal: new AbortController().signal, maxTurns: 1,
    afterToolCall: truncateToolCallResult,
  })
  assert.equal(result.reason, 'max_turns')
  assert.equal(childCalls, 6)
  const block = (result.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
  assert.equal(block?.is_error, true)
  assert.match(String(block?.content), /max_turns/)
})

test('explorer launch limit is bound to one tool instance', async () => {
  let calls = 0
  const callModel: CallModel = async () => {
    calls += 1
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'report' }], usage: modelUsage(1, 1) }
  }
  const tool = createExplorerTool(callModel, async () => 1)
  const prepared = tool.prepare(handoff)
  const signal = new AbortController().signal
  assert.equal((await prepared.execute(env, signal)).isError, false)
  assert.equal((await prepared.execute(env, signal)).isError, false)
  const third = await prepared.execute(env, signal)
  assert.equal(third.isError, true)
  if (third.isError) assert.equal(third.error.code, 'TASK_LIMIT')
  assert.equal(calls, 2)
  assert.equal((await createExplorerTool(callModel, async () => 1).prepare(handoff).execute(env, signal)).isError, false)
})

test('repeated child read failure is reported as TASK_NO_PROGRESS', async () => {
  let calls = 0
  const callModel: CallModel = async () => {
    calls += 1
    return {
      stop_reason: 'tool_use',
      content: [toolUse(`missing-${calls}`, 'read_file', { path: 'missing.txt' })],
      usage: modelUsage(1, 1),
    }
  }
  const brokenEnv = {
    ...env,
    readFile: async () => { throw new Error('ENOENT') },
  }
  const result = await createExplorerTool(callModel, async () => 1)
    .prepare(handoff).execute(brokenEnv, new AbortController().signal)
  assert.equal(result.isError, true)
  if (result.isError) assert.equal(result.error.code, 'TASK_NO_PROGRESS')
  assert.equal(calls, 4)
})

test('cancelling a child aborts the parent with paired messages', async () => {
  const controller = new AbortController()
  const callModel: CallModel = async (request) => {
    if (request.tools.some((tool) => tool.name === 'task')) {
      return { stop_reason: 'tool_use', content: [toolUse('task-1', 'task', handoff)], usage: modelUsage(1, 1) }
    }
    assert.equal(request.signal, controller.signal)
    controller.abort()
    request.signal.throwIfAborted()
    throw new Error('unreachable')
  }
  const result = await runAgent({
    messages: [{ role: 'user', content: 'investigate' }], system: testSystem(),
    callModel, countInputTokens: async () => 1,
    tools: [createExplorerTool(callModel, async () => 1)], env,
    signal: controller.signal, afterToolCall: truncateToolCallResult,
  })
  assert.equal(result.reason, 'aborted')
  assert.equal(result.messages.length, 3)
  const block = (result.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
  assert.equal(block?.tool_use_id, 'task-1')
  assert.equal(block?.is_error, true)
})

test('repeated failure warns, skips execution, then stops with a paired batch', async () => {
  let executions = 0
  let calls = 0
  const events: AgentEvent[] = []
  const failingTool = {
    definition: { name: 'broken', input_schema: { type: 'object' as const } },
    prepare: () => ({ execute: () => {
      executions += 1
      return { isError: true as const, content: 'still broken', error: { code: 'BROKEN', message: 'still broken' } }
    } }),
  }
  const result = await runAgent({
    messages: [{ role: 'user', content: 'try once' }], system: testSystem(),
    callModel: async () => {
      calls += 1
      return {
        stop_reason: 'tool_use',
        content: calls === 4
          ? [toolUse(`bad-${calls}`, 'broken', { a: 1 }), toolUse('later', 'broken', { a: 2 })]
          : [toolUse(`bad-${calls}`, 'broken', { a: 1 })],
        usage: modelUsage(1, 1),
      }
    },
    countInputTokens: async () => 1,
    tools: [failingTool], env, signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
    onEvent: (event) => events.push(event),
  })
  assert.equal(result.reason, 'no_progress')
  assert.equal(calls, 4)
  assert.equal(executions, 2)
  assert.equal(result.usageDelta.inputTokens, 4)
  assert.equal(result.messages.length, 9)
  const warning = (result.messages[6]?.content as Anthropic.ToolResultBlockParam[])[0]
  assert.match(String(warning?.content), /not executed again/)
  const last = result.messages[8]?.content as Anthropic.ToolResultBlockParam[]
  assert.deepEqual(last.map((block) => block.tool_use_id), ['bad-4', 'later'])
  assert.ok(last.every((block) => block.is_error))
  assert.equal(events.at(-1)?.type, 'run_end')
})

test('a changed successful call resets the repeated-failure guard', async () => {
  let executions = 0
  let calls = 0
  const tool = {
    definition: { name: 'flaky', input_schema: { type: 'object' as const } },
    prepare: (input: unknown) => ({ execute: () => {
      executions += 1
      return (input as { action: string }).action === 'fix'
        ? { isError: false as const, content: 'fixed' }
        : { isError: true as const, content: 'broken', error: { code: 'BROKEN', message: 'broken' } }
    } }),
  }
  const result = await runAgent({
    messages: [{ role: 'user', content: 'repair' }], system: testSystem(),
    callModel: async () => {
      calls += 1
      return calls === 6
        ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage: modelUsage(1, 1) }
        : {
            stop_reason: 'tool_use',
            content: [toolUse(`call-${calls}`, 'flaky', { action: calls === 4 ? 'fix' : 'retry' })],
            usage: modelUsage(1, 1),
          }
    },
    countInputTokens: async () => 1, tools: [tool], env,
    signal: new AbortController().signal, afterToolCall: truncateToolCallResult,
  })
  assert.equal(result.reason, 'done')
  assert.equal(executions, 4)
})
