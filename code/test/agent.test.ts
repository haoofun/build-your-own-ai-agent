import { emptyUsage } from '../src/usage.js'
import { truncateToolCallResult } from '../src/context.js'
import {
  modelUsage,
  testSystem,
} from './test-fixtures.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent } from '../src/agent.js'
import type { AgentEvent } from '../src/agent.js'
import type { ExecutionEnv } from '../src/env.js'
import type {
  CallModel,
  ModelResponse,
} from '../src/model.js'
import { tools, type Tool } from '../src/tools.js'

const CART = 'practice/cart/src/cart.js'
const FORMAT = 'practice/cart/src/format.js'

const noToolEnv: ExecutionEnv = {
  cwd: '/workspace',
  absolutePath: (filePath) => `/workspace/${filePath}`,
  readFile: async () => {
    throw new Error('unexpected tool execution')
  },
  writeFile: async () => {
    throw new Error('unexpected tool execution')
  },
  listFiles: async () => {
    throw new Error('unexpected tool execution')
  },
  exec: async () => {
    throw new Error('unexpected tool execution')
  },
  execFile: async () => {
    throw new Error('unexpected tool execution')
  },
}

test('replays the practice/cart transcript without touching disk', async () => {
  const files = new Map([
    [
      CART,
      'export function cartTotal(items) {\n' +
      '  return items.reduce((sum, item) => sum + item.price * item.qty)\n' +
      '}\n',
    ],
  ])

  const env: ExecutionEnv = {
    cwd: '/workspace',
    absolutePath: (filePath) => `/workspace/${filePath}`,
    readFile: async (path) => {
      const content = files.get(path)
      if (content === undefined) {
        throw new Error(
          `ENOENT: no such file or directory, open '${path}'`,
        )
      }
      return content
    },
    writeFile: async (path, content) => {
      files.set(path, content)
    },
    listFiles: async () => [],
    exec: async () => {
      const fixed =
        files.has(FORMAT) &&
        (files.get(CART) ?? '').includes('item.qty, 0)')

      return fixed
        ? { code: 0, stdout: '# pass 3\n# fail 0', stderr: '' }
        : { code: 1, stdout: '# pass 0\n# fail 3', stderr: 'ERR_MODULE_NOT_FOUND' }
    },
    execFile: async () => ({
      code: 1,
      stdout: '',
      stderr: '',
    }),
  }

  const recorded: ModelResponse[] = [
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_read',
        name: 'read_file',
        input: { path: FORMAT },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(100, 20),
    },
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_write',
        name: 'write_file',
        input: {
          path: FORMAT,
          content:
            'export function formatPrice(value) {\n' +
            '  return `¥${value.toFixed(2)}`\n' +
            '}\n',
        },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(140, 60),
    },
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_edit',
        name: 'edit_file',
        input: {
          path: CART,
          old_string: '  return items.reduce((sum, item) => sum + item.price * item.qty)',
          new_string: '  return items.reduce((sum, item) => sum + item.price * item.qty, 0)',
        },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(200, 40),
    },
    {
      content: [{
        type: 'tool_use',
        id: 'toolu_test',
        name: 'bash',
        input: { command: 'cd practice/cart && node --test' },
      }],
      stop_reason: 'tool_use',
      usage: modelUsage(240, 20),
    },
    {
      content: [{
        type: 'text',
        text: '补上了 format.js，并给 reduce 加上初始值 0，三个测试全部通过。',
      }],
      stop_reason: 'end_turn',
      usage: modelUsage(300, 30),
    },
  ]

  const callModel: CallModel = async () => {
    const next = recorded.shift()
    if (!next) throw new Error('no recorded response left')
    return next
  }

  const input: Anthropic.MessageParam[] = [
    {
      role: 'user',
      content: '跑一下 practice/cart 的测试，挂了就修好。',
    },
  ]

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: input,
    system: testSystem('Test system prompt.'),
    callModel,
    tools,
    env,
    signal: new AbortController().signal,
    beforeToolCall: async () => ({ action: 'continue' }),
  })
  const toolResults = result.messages
    .filter(
      (message) =>
        message.role === 'user' &&
        typeof message.content !== 'string',
    )
    .flatMap(
      (message) =>
        message.content as Anthropic.ToolResultBlockParam[],
    )

  assert.equal(recorded.length, 0)
  assert.equal(input.length, 1)
  assert.match(files.get(CART) ?? '', /item\.qty, 0\)/)
  assert.equal(toolResults.length, 4)
  assert.equal(toolResults[0]?.is_error, true)
})

test('emits ordered events and returns usage', async () => {
  const events: AgentEvent[] = []
  const callModel: CallModel = async (request) => {
    request.onTextDelta('done')
    return {
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn',
      usage: modelUsage(7, 2),
    }
  }

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: [{ role: 'user', content: 'hi' }],
    system: testSystem(),
    callModel,
    tools: [],
    env: noToolEnv,
    signal: new AbortController().signal,
    onEvent: (event) => events.push(event),
  })

  assert.equal(result.reason, 'done')
  assert.deepEqual(result.usageDelta, {
    ...emptyUsage(),
    inputTokens: 7,
    outputTokens: 2,
  })
  assert.deepEqual(events.map((event) => event.type), [
    'context_usage',
    'text_delta',
    'run_end',
  ])
})

test('does not commit a partial assistant message', async () => {
  const input = [{ role: 'user' as const, content: 'hi' }]
  const callModel: CallModel = async (request) => {
    request.onTextDelta('half sentence')
    throw new Error('stream interrupted')
  }

  const result = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: input,
    system: testSystem(),
    callModel,
    tools: [],
    env: noToolEnv,
    signal: new AbortController().signal,
  })

  assert.equal(result.reason, 'failed')
  assert.deepEqual(result.messages, input)
  assert.deepEqual(result.error, {
    code: 'RUN_FAILED',
    message: 'stream interrupted',
  })
})

test('counts the complete next request and replaces observed input across turns', async () => {
  const events: AgentEvent[] = []
  let calls = 0
  const counts: number[] = []
  const result = await runAgent({
    messages: [{ role: 'user', content: 'inspect' }],
    system: testSystem('test system'),
    tools,
    env: { ...noToolEnv, readFile: async () => 'evidence' },
    signal: new AbortController().signal,
    afterToolCall: truncateToolCallResult,
    onEvent: (event) => events.push(event),
    countInputTokens: async (request) => {
      assert.deepEqual(
        request.system,
        testSystem('test system'),
      )
      assert.deepEqual(request.tools, tools.map((tool) => tool.definition))
      counts.push(request.messages.length)
      return counts.length === 1 ? 321 : 456
    },
    callModel: async () => {
      calls += 1
      return {
        content: calls === 1
          ? [{ type: 'tool_use', id: 'read', name: 'read_file', input: { path: 'notes' } }]
          : [{ type: 'text', text: 'done' }],
        stop_reason: calls === 1 ? 'tool_use' : 'end_turn',
        usage: {
          ...modelUsage(10, 5), cache_read_input_tokens: 80,
          cache_creation_input_tokens: 20,
          cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 },
        },
      }
    },
  })
  assert.equal(result.reason, 'done')
  assert.deepEqual(counts, [1, 3])
  assert.deepEqual(result.context, { nextEstimatedInputTokens: 456, lastObservedInputTokens: 110 })
  assert.equal(result.usageDelta.inputTokens, 20)
  assert.equal(result.usageDelta.cacheReadInputTokens, 160)
  assert.equal(result.usageDelta.cacheCreationInputTokens, 40)
  assert.deepEqual(events.filter((event) => event.type === 'context_usage'), [
    { type: 'context_usage', nextEstimatedInputTokens: 321 },
    { type: 'context_usage', nextEstimatedInputTokens: 456, lastObservedInputTokens: 110 },
  ])
})

for (const mode of ['success', 'execute_error', 'unknown', 'invalid', 'blocked', 'hook_error', 'hook_abort'] as const) {
  test(`post-tool policy lifecycle: ${mode}`, async () => {
    let executions = 0
    let afterCalls = 0
    let modelCalls = 0
    const events: AgentEvent[] = []
    const controller = new AbortController()
    const content = 'HEAD\n' + 'line\n'.repeat(100_000) + 'TAIL'
    const tool: Tool = {
      definition: { name: 'large', input_schema: { type: 'object' } },
      prepare: () => {
        if (mode === 'invalid') throw new Error('invalid input')
        return { execute: () => {
          executions += 1
          if (mode === 'execute_error') throw new Error(content)
          return { isError: false, content }
        } }
      },
    }
    const result = await runAgent({
      messages: [{ role: 'user', content: 'inspect' }],
      system: testSystem(), tools: [tool], env: noToolEnv,
      signal: controller.signal,
      countInputTokens: async () => 321,
      onEvent: (event) => events.push(event),
      beforeToolCall: async () => mode === 'blocked'
        ? { action: 'block', reason: 'blocked' } : { action: 'continue' },
      afterToolCall: async (context, output, signal) => {
        afterCalls += 1
        assert.equal(output.isError, mode === 'execute_error')
        if (mode === 'hook_error') throw new Error('post failed')
        if (mode === 'hook_abort') {
          controller.abort(new Error('cancelled'))
          signal.throwIfAborted()
        }
        return truncateToolCallResult(context, output, signal)
      },
      callModel: async () => {
        modelCalls += 1
        return {
          content: modelCalls === 1
            ? [{ type: 'tool_use', id: 'large-1', name: mode === 'unknown' ? 'missing' : 'large', input: {} }]
            : [{ type: 'text', text: 'done' }],
          stop_reason: modelCalls === 1 ? 'tool_use' : 'end_turn',
          usage: modelUsage(1, 1),
        }
      },
    })
    const attempted = !['unknown', 'invalid', 'blocked'].includes(mode)
    assert.equal(executions, attempted ? 1 : 0)
    assert.equal(afterCalls, attempted ? 1 : 0)
    assert.equal(result.reason, mode === 'hook_abort' ? 'aborted' : 'done')
    const event = events.find((event) => event.type === 'tool_end')
    assert.ok(event && event.type === 'tool_end')
    const blocks = result.messages[2]?.content as Anthropic.ToolResultBlockParam[]
    assert.equal(blocks[0]?.tool_use_id, 'large-1')
    assert.equal(blocks[0]?.content, event.result.content)
    assert.equal(Boolean(blocks[0]?.is_error), mode !== 'success')
    if (mode === 'success' || mode === 'execute_error') {
      assert.ok(event.result.content.length <= 20_000)
      assert.match(event.result.content, /^HEAD/)
      assert.match(event.result.content, /TAIL$/)
      assert.match(event.result.content, /tool output truncated/)
    }
    if (mode === 'hook_error') assert.match(event.result.content, /post failed/)
  })
}

for (const abort of [false, true]) {
  test(`token counting ${abort ? 'cancellation' : 'failure'} prevents the model request`, async () => {
    const controller = new AbortController()
    let calls = 0
    const input = [{ role: 'user' as const, content: 'hi' }]
    const result = await runAgent({
      messages: input, system: testSystem(), tools: [], env: noToolEnv,
      signal: controller.signal, afterToolCall: truncateToolCallResult,
      countInputTokens: async ({ signal }) => {
        if (abort) controller.abort(new Error('cancelled'))
        signal.throwIfAborted()
        throw new Error('counter unavailable')
      },
      callModel: async () => {
        calls += 1
        throw new Error('must not call model')
      },
    })
    assert.equal(calls, 0)
    assert.equal(result.reason, abort ? 'aborted' : 'failed')
    assert.deepEqual(result.messages, input)
    assert.deepEqual(result.usageDelta, emptyUsage())
  })
}
