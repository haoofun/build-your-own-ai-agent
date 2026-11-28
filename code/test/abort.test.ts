import { truncateToolCallResult } from '../src/context.js'
import {
  modelUsage,
  testSystem,
} from './test-fixtures.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdtemp,
  readFile,
  rm,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runAgent } from '../src/agent.js'
import {
  nodeEnv,
  type ExecutionEnv,
} from '../src/env.js'
import type { CallModel } from '../src/model.js'
import { tools } from '../src/tools.js'

async function waitForFile(
  filePath: string,
): Promise<string> {
  const deadline = Date.now() + 2_000

  while (Date.now() < deadline) {
    try {
      return (await readFile(filePath, 'utf8')).trim()
    } catch {
      await new Promise((resolve) =>
        setTimeout(resolve, 10),
      )
    }
  }

  throw new Error(`Timed out waiting for ${filePath}`)
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code =
      error !== null &&
      typeof error === 'object' &&
      'code' in error
        ? error.code
        : undefined
    return code === 'EPERM'
  }
}

async function waitForExit(pid: number): Promise<void> {
  const deadline = Date.now() + 2_000

  while (Date.now() < deadline) {
    if (!processExists(pid)) return
    await new Promise((resolve) =>
      setTimeout(resolve, 20),
    )
  }

  assert.fail(`process ${pid} is still alive`)
}

test(
  'aborting a shell command removes its child process group',
  { skip: process.platform === 'win32' },
  async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'byoaa-abort-'),
    )
    const shellPidFile = path.join(directory, 'shell.pid')
    const childPidFile = path.join(directory, 'child.pid')
    const controller = new AbortController()
    const command = [
      `echo $$ > ${JSON.stringify(shellPidFile)}`,
      'sleep 60 &',
      `echo $! > ${JSON.stringify(childPidFile)}`,
      'wait',
    ].join('\n')

    try {
      const running = nodeEnv.exec(
        command,
        controller.signal,
      )
      const shellPid = Number(
        await waitForFile(shellPidFile),
      )
      const childPid = Number(
        await waitForFile(childPidFile),
      )

      controller.abort(new Error('cancelled'))

      await assert.rejects(running, /cancelled/)
      await Promise.all([
        waitForExit(shellPid),
        waitForExit(childPid),
      ])
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      })
    }
  },
)

function abortingEnv(): ExecutionEnv {
  return {
    cwd: '/workspace',
    absolutePath: (filePath) => `/workspace/${filePath}`,
    readFile: async () => '',
    writeFile: async () => {},
    listFiles: async () => [],
    exec: async (_command, signal) =>
      await new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(signal.reason),
          { once: true },
        )
      }),
    execFile: async () => ({
      code: 0,
      stdout: '',
      stderr: '',
    }),
  }
}

test('an aborted run keeps messages paired and a later run can continue', async () => {
  const controller = new AbortController()
  const toolCall: CallModel = async () => ({
    content: [{
      type: 'tool_use',
      id: 'toolu_sleep',
      name: 'bash',
      input: { command: 'sleep 60' },
    }],
    stop_reason: 'tool_use',
    usage: modelUsage(1, 1),
  })
  const input = [{
    role: 'user' as const,
    content: 'wait',
  }]
  const running = runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: input,
    system: testSystem(),
    callModel: toolCall,
    tools,
    env: abortingEnv(),
    signal: controller.signal,
    beforeToolCall: async () => ({ action: 'continue' }),
  })

  setTimeout(() => {
    controller.abort(new Error('cancelled'))
  }, 10)

  const aborted = await running

  assert.equal(aborted.reason, 'aborted')
  assert.equal(aborted.messages.length, 3)
  assert.equal(aborted.messages[1]?.role, 'assistant')
  assert.equal(aborted.messages[2]?.role, 'user')
  assert.match(
    JSON.stringify(aborted.messages[2]),
    /TOOL_ABORTED|Tool execution was cancelled/,
  )

  const continued = await runAgent({
    countInputTokens: async () => 0,
    afterToolCall: truncateToolCallResult,
    messages: aborted.messages,
    system: testSystem(),
    callModel: async () => ({
      content: [{ type: 'text', text: 'continued' }],
      stop_reason: 'end_turn',
      usage: modelUsage(1, 1),
    }),
    tools,
    env: abortingEnv(),
    signal: new AbortController().signal,
  })
  assert.equal(continued.reason, 'done')
})
