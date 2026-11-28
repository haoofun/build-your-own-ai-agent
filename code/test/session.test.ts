import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendFile,
  mkdtemp,
  rm,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  appendSessionSnapshot,
  createSessionState,
  loadSessionSnapshot,
  parseSessionState,
  parseSessionSnapshot,
} from '../src/session.js'

test('recovers the previous snapshot from a truncated tail', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'byoaa-session-'),
  )
  const file = path.join(directory, 'session.jsonl')
  const cwd = path.resolve(directory)
  try {
    const first = createSessionState()
    first.messages.push({ role: 'user', content: 'one' })
    const second = createSessionState()
    second.messages.push({ role: 'user', content: 'two' })
    second.usageTotals.inputTokens = 42

    await appendSessionSnapshot(file, cwd, first)
    await appendSessionSnapshot(file, cwd, second)
    await appendFile(file, '{"messages":[', 'utf8')

    const restored = await loadSessionSnapshot(file, cwd)
    assert.deepEqual(restored.snapshot.state, second)
    assert.match(restored.warning ?? '', /incomplete final/)

    const third = createSessionState()
    third.messages.push({ role: 'user', content: 'three' })
    await appendSessionSnapshot(file, cwd, third)
    const continued = await loadSessionSnapshot(file, cwd)
    assert.deepEqual(continued.snapshot.state, third)
    assert.equal(continued.warning, undefined)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('rejects an orphan tool_result snapshot', () => {
  const state = createSessionState()
  const raw = {
    ...state,
    messages: [{
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'missing',
        content: 'bad',
      }],
    }],
  }
  assert.equal(parseSessionState(raw), undefined)
})

test('rejects malformed tool_use and duplicate tool ids', () => {
  const state = createSessionState()
  assert.equal(parseSessionState({
    ...state,
    messages: [{
      role: 'assistant',
      content: [{
        type: 'tool_use',
        name: 'read_file',
        input: {},
      }],
    }],
  }), undefined)

  assert.equal(parseSessionState({
    ...state,
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'same', name: 'a', input: {} },
          { type: 'tool_use', id: 'same', name: 'b', input: {} },
        ],
      },
      {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'same',
          content: 'one result cannot settle two calls',
        }],
      },
    ],
  }), undefined)
})

test('rejects unknown content blocks before replay', () => {
  const state = createSessionState()
  assert.equal(parseSessionState({
    ...state,
    messages: [{
      role: 'assistant',
      content: [{ type: 'future_or_corrupt_block' }],
    }],
  }), undefined)
})

test('round-trips thinking blocks verbatim', () => {
  const state = createSessionState()
  const messages = [
    {
      role: 'assistant',
      content: [
        {
          type: 'thinking',
          thinking: 'read the failing test first',
          signature: 'sig-abc',
        },
        { type: 'redacted_thinking', data: 'opaque-payload' },
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'read_file',
          input: { path: 'a.ts' },
        },
      ],
    },
    {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        content: 'ok',
      }],
    },
  ]

  // 走一次真实的 JSON 往返，否则测不到序列化丢字段。
  const raw = JSON.parse(
    JSON.stringify({ ...state, messages }),
  )
  const parsed = parseSessionState(raw)

  assert.ok(parsed)
  // 逐字相等：signature / data 少一个字符，下一次请求就是 400。
  assert.deepEqual(parsed.messages, messages)
})

test('rejects a thinking block that lost its signature', () => {
  const state = createSessionState()
  assert.equal(parseSessionState({
    ...state,
    messages: [{
      role: 'assistant',
      content: [{
        type: 'thinking',
        thinking: 'signature was stripped by a lossy writer',
      }],
    }],
  }), undefined)
})

test('does not restore persisted permission memory', () => {
  const raw = {
    ...createSessionState(),
    approvalMemory: ['bash:npm publish'],
  }
  const restored = parseSessionState(raw)
  assert.ok(restored)
  assert.equal('approvalMemory' in restored, false)
  assert.deepEqual(Object.keys(restored).sort(), [
    'messages',
    'planMode',
    'skills',
    'todos',
    'usageTotals',
  ])
})

test('does not fall back from a versioned complete snapshot', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'byoaa-session-'),
  )
  const file = path.join(directory, 'session.jsonl')
  const cwd = path.resolve(directory)
  try {
    await appendSessionSnapshot(file, cwd, createSessionState())
    await appendFile(file, JSON.stringify({
      version: 1,
      cwd,
      savedAt: Date.now(),
      state: createSessionState(),
    }) + '\n', 'utf8')
    await assert.rejects(
      loadSessionSnapshot(file, cwd),
      /Versioned session snapshots are unsupported/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('does not fall back from a malformed complete line', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-session-'))
  const file = path.join(directory, 'session.jsonl')
  try {
    await appendSessionSnapshot(file, directory, createSessionState())
    await appendFile(file, '{"state":\n', 'utf8')
    await assert.rejects(loadSessionSnapshot(file, directory), SyntaxError)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('does not skip an invalid complete snapshot before a truncated tail', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-session-'))
  const file = path.join(directory, 'session.jsonl')
  try {
    await appendSessionSnapshot(file, directory, createSessionState())
    await appendFile(file, JSON.stringify({
      cwd: directory,
      savedAt: Date.now(),
      state: { messages: [], usageTotals: { inputTokens: -1 } },
    }) + '\n', 'utf8')
    await appendFile(file, '{"state":', 'utf8')
    await assert.rejects(loadSessionSnapshot(file, directory), /state is invalid/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('rejects a non-absolute snapshot cwd', () => {
  assert.throws(
    () => parseSessionSnapshot({
      cwd: 'relative/path',
      savedAt: Date.now(),
      state: createSessionState(),
    }),
    /cwd must be absolute/,
  )
})

test('rejects a different current cwd by default', async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'byoaa-session-'),
  )
  const file = path.join(directory, 'session.jsonl')
  try {
    await appendSessionSnapshot(
      file,
      '/project-a',
      createSessionState(),
    )
    await assert.rejects(
      loadSessionSnapshot(file, '/project-b'),
      /Session cwd mismatch/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
