import { truncateToolCallResult } from '../src/context.js'
import {
  modelUsage,
  testSystem,
} from './test-fixtures.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent } from '../src/agent.js'
import type { ExecutionEnv } from '../src/env.js'
import type {
  CallModel,
  ModelResponse,
} from '../src/model.js'
import { checkApproval } from '../src/permission.js'
import {
  tools,
  type ApprovalRequest,
} from '../src/tools.js'

function makeEnv(): {
  env: ExecutionEnv
  execCalls: string[]
  readCalls: { count: number }
} {
  const execCalls: string[] = []
  const readCalls = { count: 0 }

  return {
    execCalls,
    readCalls,
    env: {
      cwd: '/workspace/demo',
      absolutePath: (filePath) => `/workspace/demo/${filePath}`,
      readFile: async () => {
        readCalls.count += 1
        return 'safe evidence'
      },
      writeFile: async () => {},
      listFiles: async () => [],
      exec: async (command) => {
        execCalls.push(command)
        return { code: 0, stdout: 'ok', stderr: '' }
      },
      execFile: async () => ({
        code: 1,
        stdout: '',
        stderr: '',
      }),
    },
  }
}

function scripted(
  responses: ModelResponse[],
  inspect?: (
    call: number,
    messages: Anthropic.MessageParam[],
  ) => void,
): CallModel {
  let call = 0

  return async (request) => {
    call += 1
    inspect?.(call, request.messages)
    const response = responses.shift()
    if (!response) throw new Error('no response left')
    return response
  }
}

test('invalid parameters fail before approval', async () => {
  let approvals = 0
  const { env, execCalls } = makeEnv()
  const responses: ModelResponse[] = [
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_bad',
        name: 'bash',
        input: { command: 42 },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(1, 1),
    },
    {
      content: [{ type: 'text', text: 'fixed' }],
      stop_reason: 'end_turn',
      usage: modelUsage(1, 1),
    },
  ]

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: [{ role: 'user', content: 'run it' }],
    system: testSystem(),
    callModel: scripted(responses),
    tools,
    env,
    signal: new AbortController().signal,
    beforeToolCall: async () => {
      approvals += 1
      return { action: 'continue' }
    },
  })

  assert.equal(result.reason, 'done')
  assert.equal(approvals, 0)
  assert.equal(execCalls.length, 0)
  assert.match(
    JSON.stringify(result.messages),
    /command must be a string/,
  )
})

test('beforeToolCall can block a prepared read-only call', async () => {
  const { env, readCalls } = makeEnv()
  const responses: ModelResponse[] = [
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_read_secret',
        name: 'read_file',
        input: { path: '.env' },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(1, 1),
    },
    {
      content: [{ type: 'text', text: 'blocked' }],
      stop_reason: 'end_turn',
      usage: modelUsage(1, 1),
    },
  ]

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: [{ role: 'user', content: 'read the secret' }],
    system: testSystem(),
    callModel: scripted(responses),
    tools,
    env,
    signal: new AbortController().signal,
    beforeToolCall: async (context) =>
      context.name === 'read_file'
        ? {
            action: 'block',
            reason: 'Reading secret files is blocked by policy.',
          }
        : { action: 'continue' },
  })

  assert.equal(result.reason, 'done')
  assert.equal(readCalls.count, 0)
  assert.match(
    JSON.stringify(result.messages),
    /blocked by policy/,
  )
})

test('mutating the hook input snapshot cannot change execution', async () => {
  const { env, execCalls } = makeEnv()
  const responses: ModelResponse[] = [
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_bash_snapshot',
        name: 'bash',
        input: { command: 'npm test' },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(1, 1),
    },
    {
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn',
      usage: modelUsage(1, 1),
    },
  ]

  await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: [{ role: 'user', content: 'run tests' }],
    system: testSystem(),
    callModel: scripted(responses),
    tools,
    env,
    signal: new AbortController().signal,
    beforeToolCall: async (context) => {
      const snapshot = context.input as { command: string }
      snapshot.command = 'npm publish'
      return { action: 'continue' }
    },
  })

  assert.deepEqual(execCalls, ['npm test'])
})

test('a denial is returned to the model and it can choose a read-only alternative', async () => {
  const { env, execCalls } = makeEnv()
  const responses: ModelResponse[] = [
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_bash',
        name: 'bash',
        input: { command: 'rm notes.txt' },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(1, 1),
    },
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_read',
        name: 'read_file',
        input: { path: 'notes.txt' },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(1, 1),
    },
    {
      content: [{
        type: 'text',
        text: 'Used a safer plan.',
      }],
      stop_reason: 'end_turn',
      usage: modelUsage(1, 1),
    },
  ]

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: [{ role: 'user', content: 'inspect notes' }],
    system: testSystem(),
    callModel: scripted(responses, (call, messages) => {
      if (call === 2) {
        assert.match(
          JSON.stringify(messages),
          /User denied permission/,
        )
      }
    }),
    tools,
    env,
    signal: new AbortController().signal,
    beforeToolCall: async (context) =>
      context.approval
        ? {
            action: 'block',
            reason: `User denied permission for ${context.approval.description}.`,
          }
        : { action: 'continue' },
  })

  assert.equal(result.reason, 'done')
  assert.equal(execCalls.length, 0)
  assert.match(
    JSON.stringify(result.messages),
    /User denied permission/,
  )
  assert.match(
    JSON.stringify(result.messages),
    /safe evidence/,
  )
})

test('always approval is scoped to one exact operation key', async () => {
  const asked: string[] = []
  const allowedForSession = new Set<string>()
  const signal = new AbortController().signal
  const { env } = makeEnv()
  const ask = async (request: ApprovalRequest) => {
    const scope = request.scope
    asked.push(
      scope.kind === 'bash'
        ? `bash:${scope.command}`
        : scope.kind,
    )
    return scope.kind === 'bash' && scope.command === 'npm test'
      ? 'session' as const
      : 'deny' as const
  }

  assert.equal(
    await checkApproval(
      {
        scope: { kind: 'bash', command: 'npm test' },
        description: 'run npm test',
      },
      env,
      signal,
      allowedForSession,
      ask,
    ),
    true,
  )
  assert.equal(
    await checkApproval(
      {
        scope: { kind: 'bash', command: 'npm test' },
        description: 'run npm test',
      },
      env,
      signal,
      allowedForSession,
      ask,
    ),
    true,
  )
  assert.equal(
    await checkApproval(
      {
        scope: { kind: 'bash', command: 'npm publish' },
        description: 'run npm publish',
      },
      env,
      signal,
      allowedForSession,
      ask,
    ),
    false,
  )
  assert.equal(allowedForSession.size, 1)
  assert.deepEqual(asked, [
    'bash:npm test',
    'bash:npm publish',
  ])
})
