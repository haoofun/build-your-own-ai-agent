import assert from 'node:assert/strict'
import test from 'node:test'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runAgent } from '../src/agent.js'
import { assertValidMessages, compactMessages } from '../src/compaction.js'
import { truncateToolCallResult } from '../src/context.js'
import type { ExecutionEnv } from '../src/env.js'
import {
  createSessionDraft,
  planModeBlock,
  planningTools,
  planContextMessage,
  settleSession,
  todoContextMessage,
} from '../src/planning.js'
import {
  appendSessionSnapshot,
  commitSessionSnapshot,
  createSessionState,
  loadSessionSnapshot,
  parseSessionSnapshot,
  parseTodos,
} from '../src/session.js'
import { modelUsage, testSystem } from './test-fixtures.js'

const env: ExecutionEnv = {
  cwd: '/workspace',
  absolutePath: (name) => `/workspace/${name}`,
  readFile: async () => '',
  writeFile: async () => { throw new Error('unexpected write') },
  listFiles: async () => [],
  exec: async () => { throw new Error('unexpected shell') },
  execFile: async () => { throw new Error('unexpected process') },
}

test('snapshot requires Todo and mode fields with valid values', () => {
  const base = createSessionState()
  assert.throws(() => parseSessionSnapshot({
    cwd: '/workspace', savedAt: 1,
    state: { messages: base.messages, usageTotals: base.usageTotals },
  }), /state is invalid/)
  assert.throws(() => parseSessionSnapshot({
    cwd: '/workspace', savedAt: 1,
    state: { ...base, planMode: 'yes' },
  }), /state is invalid/)
  assert.throws(() => parseSessionSnapshot({
    cwd: '/workspace', savedAt: 1,
    state: { ...base, todos: [{ content: 'one', status: 'unknown' }] },
  }), /state is invalid/)
})

test('complete malformed snapshot fails closed', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-malformed-'))
  const file = path.join(directory, 'session.jsonl')
  try {
    const initial = createSessionState()
    initial.messages = [{ role: 'user', content: 'remember this' }]
    await appendSessionSnapshot(file, directory, initial)
    await appendFile(file, JSON.stringify({
      cwd: directory, savedAt: 2,
      state: { ...initial, todos: [{ content: 'bad', status: 'unknown' }] },
    }) + '\n')
    await assert.rejects(loadSessionSnapshot(file, directory), /state is invalid/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a failed Session append never returns a new current state', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-save-fail-'))
  try {
    let current = createSessionState()
    const next = { ...current, planMode: true, messages: [planContextMessage(true)] }
    // Opening an existing directory as a JSONL file fails. The same commit
    // path also treats an error after writing bytes as uncertain and fatal.
    await assert.rejects(async () => {
      current = await commitSessionSnapshot(directory, directory, next)
    }, /Session save status is unknown/)
    assert.equal(current.planMode, false)
    assert.deepEqual(current.messages, [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Todo list validates the whole replacement before changing draft', async () => {
  const initial = createSessionState()
  const draft = createSessionDraft(initial)
  const todo = planningTools(draft, async () => false)[0]!
  assert.equal(parseTodos([{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'in_progress' }]), undefined)
  assert.throws(() => todo.prepare({ todos: [
    { content: 'one', status: 'in_progress' },
    { content: 'two', status: 'in_progress' },
  ] }), /Invalid Todo list/)
  assert.equal(JSON.stringify(draft.todos), '[]')
  const replacement = [{ content: 'inspect source', status: 'in_progress' as const }]
  const result = await todo.prepare({ todos: replacement }).execute(env, new AbortController().signal)
  assert.equal(result.isError, false)
  assert.deepEqual(JSON.parse(result.content), replacement)
  replacement[0]!.content = 'changed externally'
  assert.equal(draft.todos[0]?.content, 'inspect source')
})

test('Todo succeeds before cancellation in one tool batch and survives restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-plan-'))
  const file = path.join(directory, 'session.jsonl')
  try {
    const current = createSessionState()
    const draft = createSessionDraft(current)
    const controller = new AbortController()
    const result = await runAgent({
      messages: [{ role: 'user', content: 'Investigate two steps' }],
      system: testSystem(),
      callModel: async () => ({
        content: [
          { type: 'tool_use', id: 'todo', name: 'todo_write', input: { todos: [
            { content: 'find code', status: 'in_progress' },
            { content: 'fix code', status: 'pending' },
          ] } },
          { type: 'tool_use', id: 'later', name: 'read_file', input: { path: 'x' } },
        ],
        stop_reason: 'tool_use',
        usage: modelUsage(11, 3),
      }),
      countInputTokens: async () => 0,
      tools: planningTools(draft, async () => false),
      env,
      signal: controller.signal,
      afterToolCall: truncateToolCallResult,
      onEvent: (event) => {
        if (event.type === 'tool_end' && event.name === 'todo_write') controller.abort()
      },
    })
    assert.equal(result.reason, 'aborted')
    assertValidMessages(result.messages)
    assert.deepEqual(current.todos, [])
    const next = settleSession(current, result, draft)
    assert.equal(next.todos[0]?.status, 'in_progress')
    assert.equal(next.usageTotals.inputTokens, 11)
    assert.match(JSON.stringify(next.messages.at(-1)), /current-todos/)
    await appendSessionSnapshot(file, directory, next)
    const raw = await readFile(file, 'utf8')
    assert.equal('version' in JSON.parse(raw.trim()), false)
    await appendFile(file, '{"state":', 'utf8')
    const restored = await loadSessionSnapshot(file, directory)
    assert.deepEqual(restored.snapshot.state, next)
    assert.match(restored.warning ?? '', /incomplete final/)
    const continuation = await runAgent({
      messages: [
        ...restored.snapshot.state.messages,
        { role: 'user', content: 'What is currently in progress?' },
      ],
      system: testSystem(),
      callModel: async (request) => {
        assert.match(JSON.stringify(request.messages), /find code/)
        return {
          content: [{ type: 'text', text: 'find code is in progress' }],
          stop_reason: 'end_turn',
          usage: modelUsage(7, 2),
        }
      },
      countInputTokens: async () => 0,
      tools: planningTools(createSessionDraft(restored.snapshot.state), async () => false),
      env,
      signal: new AbortController().signal,
      afterToolCall: truncateToolCallResult,
    })
    assert.equal(continuation.reason, 'done')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Plan mode blocks approval before the approval hook and exit needs confirmation', async () => {
  const draft = createSessionDraft(createSessionState())
  const [, enter, exit] = planningTools(draft, async () => false)
  await enter!.prepare({}).execute(env, new AbortController().signal)
  const writeContext = {
    id: 'w', name: 'write_file', input: {},
    approval: { scope: { kind: 'path', path: 'x' }, description: 'write x' },
  } as const
  const blocked = planModeBlock(draft, writeContext)
  assert.equal(blocked?.action, 'block')
  assert.equal(planModeBlock(draft, { id: 'r', name: 'read_file', input: {} }), undefined)
  const denied = await exit!.prepare({ plan: 'Inspect source, then propose a change.' }).execute(env, new AbortController().signal)
  assert.equal(denied.isError, true)
  assert.equal(draft.planMode, true)
  let reviewedPlan = ''
  const approvedExit = planningTools(draft, async (plan) => {
    reviewedPlan = plan
    return true
  })[2]!
  const approved = await approvedExit.prepare({ plan: 'Inspect source, then propose a change.' }).execute(env, new AbortController().signal)
  assert.equal(approved.isError, false)
  assert.equal(reviewedPlan, 'Inspect source, then propose a change.')
  assert.equal(draft.planMode, false)
  assert.equal(planModeBlock(draft, writeContext), undefined)
})

test('entering plan mode in a tool batch blocks a later write in that batch', async () => {
  const draft = createSessionDraft(createSessionState())
  let approvals = 0
  let writes = 0
  const writableEnv: ExecutionEnv = {
    ...env,
    writeFile: async () => { writes += 1 },
  }
  let calls = 0
  const result = await runAgent({
    messages: [{ role: 'user', content: 'Make a plan first' }],
    system: testSystem(),
    callModel: async () => {
      calls += 1
      return calls === 1
        ? {
            content: [
              { type: 'tool_use', id: 'enter', name: 'enter_plan_mode', input: {} },
              { type: 'tool_use', id: 'write', name: 'write_file', input: { path: 'x', content: 'bad' } },
            ],
            stop_reason: 'tool_use' as const,
            usage: modelUsage(10, 3),
          }
        : {
            content: [{ type: 'text', text: 'Here is the plan.' }],
            stop_reason: 'end_turn' as const,
            usage: modelUsage(12, 4),
          }
    },
    countInputTokens: async () => 0,
    tools: [...planningTools(draft, async () => false), {
      definition: {
        name: 'write_file', description: 'write',
        input_schema: { type: 'object', properties: {} },
      },
      prepare: () => ({
        approval: { scope: { kind: 'path' as const, path: 'x' }, description: 'write x' },
        execute: async (runtime: ExecutionEnv, signal: AbortSignal) => {
          await runtime.writeFile('x', 'bad', signal)
          return { isError: false as const, content: 'written' }
        },
      }),
    }],
    env: writableEnv,
    signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
    beforeToolCall: async (context) => {
      const blocked = planModeBlock(draft, context)
      if (blocked) return blocked
      if (context.approval) approvals += 1
      return { action: 'continue' }
    },
  })
  assert.equal(result.reason, 'done')
  assert.equal(draft.planMode, true)
  assert.equal(approvals, 0)
  assert.equal(writes, 0)
  assert.match(JSON.stringify(result.messages), /Plan mode blocks write x/)
})

test('Todo and mode snapshots appear once on change and are pinned across compaction', async () => {
  const current = createSessionState()
  const draft = createSessionDraft(current)
  draft.todos = [{ content: 'inspect original file', status: 'in_progress' }]
  draft.planMode = true
  const run = {
    reason: 'done' as const,
    messages: [{ role: 'user' as const, content: 'root' }],
    usageDelta: current.usageTotals,
    context: { nextEstimatedInputTokens: 0 },
  }
  const next = settleSession(current, run, draft)
  assert.match(JSON.stringify(next.messages), /current-todos/)
  assert.match(JSON.stringify(next.messages), /plan-mode/)
  const unchanged = settleSession(next, { ...run, messages: next.messages }, createSessionDraft(next))
  assert.equal(unchanged.messages.length, next.messages.length)
  const compacted = await compactMessages({
    messages: [
      ...next.messages,
      { role: 'assistant', content: 'Earlier investigation complete.' },
      { role: 'user', content: 'Continue the task' },
    ],
    rootTask: 'Continue the task',
    rootTaskIndex: next.messages.length + 1,
    callModel: async () => ({
      content: [{ type: 'text', text: 'Summary of earlier investigation.' }],
      stop_reason: 'end_turn',
      usage: modelUsage(2, 2),
    }),
    signal: new AbortController().signal,
    system: testSystem(),
    keepRecentTokens: 0,
    pinned: [todoContextMessage(draft.todos), planContextMessage(draft.planMode)],
    onUsageDelta: () => {},
  })
  assert.match(JSON.stringify(compacted.messages), /inspect original file/)
  assert.match(JSON.stringify(compacted.messages), /plan-mode/)
  assertValidMessages(compacted.messages)
})
