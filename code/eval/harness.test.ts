import Anthropic from '@anthropic-ai/sdk'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CallModel, ModelUsage } from '../src/model.js'
import { runAttempt } from './run-attempt.js'
import type { EvalConfig } from './types.js'

const MODEL = 'claude-haiku-4-5-20251001'

function usage(input = 10, output = 5): ModelUsage {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_creation: {
      ephemeral_5m_input_tokens: 0,
      ephemeral_1h_input_tokens: 0,
    },
  }
}

function config(overrides: Partial<EvalConfig> = {}): EvalConfig {
  return {
    schemaVersion: 1,
    name: 'test',
    model: MODEL,
    temperature: 0,
    maxTurns: 2,
    maxTokensPerRequest: 32,
    timeoutMs: 5_000,
    maxSettledTokens: 10_000,
    maxUsd: 1,
    approvalPolicy: 'allow_all_recorded',
    features: { compaction: false, todo: false },
    pricingSnapshot: 'eval/pricing/test.json',
    ...overrides,
  }
}

async function makeProject(manifest?: unknown) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'byoaa-harness-test-'))
  const fixture = path.join(root, 'practice', 'fixture')
  const tasks = path.join(root, 'eval', 'tasks')
  const pricing = path.join(root, 'eval', 'pricing')
  const output = path.join(root, 'eval', 'runs', 'test-run')
  await Promise.all([
    mkdir(fixture, { recursive: true }),
    mkdir(tasks, { recursive: true }),
    mkdir(pricing, { recursive: true }),
    mkdir(output, { recursive: true }),
  ])
  await writeFile(path.join(fixture, 'state.txt'), 'original')
  await writeFile(
    path.join(tasks, 'fixture.json'),
    `${JSON.stringify(manifest ?? {
      schemaVersion: 1,
      id: 'fixture',
      taskVersion: '1.0.0',
      stratum: 'general',
      fixture: '../../practice/fixture',
      prompt: 'finish the fixture',
      oracles: [{
        type: 'file_state',
        path: 'state.txt',
        equals: 'mutated',
      }],
    })}\n`,
  )
  await writeFile(path.join(pricing, 'test.json'), `${JSON.stringify({
    schemaVersion: 1,
    effectiveDate: '2026-08-25',
    currency: 'USD',
    model: MODEL,
    source: 'test fixture',
    usdPerMillionTokens: {
      input: 1,
      output: 5,
      cacheRead: 0.1,
      cacheCreation5m: 1.25,
      cacheCreation1h: 2,
    },
  })}\n`)
  return {
    root,
    fixture,
    manifestPath: path.join(tasks, 'fixture.json'),
    output,
  }
}

function finalResponse(modelUsage: ModelUsage): CallModel {
  return async () => ({
    content: [{ type: 'text', text: 'done' }],
    stop_reason: 'end_turn',
    usage: modelUsage,
  })
}

async function attempt(options: {
  project: Awaited<ReturnType<typeof makeProject>>
  attemptId: string
  seen?: string[]
  evalConfig?: EvalConfig
  callModel?: CallModel
  signal?: AbortSignal
}) {
  const evalConfig = options.evalConfig ?? config()
  return await runAttempt({
    projectRoot: options.project.root,
    manifestPath: options.project.manifestPath,
    config: evalConfig,
    configRaw: JSON.stringify(evalConfig),
    attemptId: options.attemptId,
    outputDirectory: options.project.output,
    signal: options.signal ?? new AbortController().signal,
    dependencies: {
      client: {} as Anthropic,
      metadata: { gitSha: 'test-sha', sdkVersion: 'test-sdk' },
      countInputTokens: async () => 1,
      callModel: options.callModel ?? finalResponse(usage()),
      async createTools({ cwd }) {
        const file = path.join(cwd, 'state.txt')
        options.seen?.push(await readFile(file, 'utf8'))
        await writeFile(file, 'mutated')
        return { tools: [], async close() {} }
      },
    },
  })
}

test('each attempt starts from a fresh copy', async () => {
  const project = await makeProject()
  const seen: string[] = []
  await attempt({ project, attemptId: '001', seen })
  await attempt({ project, attemptId: '002', seen })
  assert.deepEqual(seen, ['original', 'original'])
  assert.equal(
    await readFile(path.join(project.fixture, 'state.txt'), 'utf8'),
    'original',
  )
})

test('soft budget keeps the settled call in usage', async () => {
  const project = await makeProject()
  const record = await attempt({
    project,
    attemptId: 'budget',
    evalConfig: config({ maxSettledTokens: 100 }),
    callModel: finalResponse(usage(90, 20)),
  })

  assert.equal(record.status, 'budget_exceeded')
  assert.equal(record.usageDelta.inputTokens, 90)
  assert.equal(record.usageDelta.outputTokens, 20)
})

test('invalid transcript oracle is invalid_task and never calls the model', async () => {
  const project = await makeProject({
    schemaVersion: 1,
    id: 'bad-oracle',
    taskVersion: '1.0.0',
    stratum: 'general',
    fixture: '../../practice/fixture',
    prompt: 'do not run',
    oracles: [{ type: 'transcript', assertion: 'tool_called' }],
  })
  let calls = 0
  const record = await attempt({
    project,
    attemptId: 'invalid',
    callModel: async () => {
      calls += 1
      return await finalResponse(usage())({} as never)
    },
  })
  assert.equal(record.status, 'invalid_task')
  assert.equal(calls, 0)
})

test('timeout and operator abort are different statuses', async () => {
  const timeoutProject = await makeProject()
  const waitsForAbort: CallModel = async (request) => {
    await new Promise<void>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => {
        reject(request.signal.reason)
      }, { once: true })
    })
    throw new Error('unreachable')
  }
  const timeout = await attempt({
    project: timeoutProject,
    attemptId: 'timeout',
    evalConfig: config({ timeoutMs: 5 }),
    callModel: waitsForAbort,
  })
  assert.equal(timeout.status, 'timeout')

  const abortProject = await makeProject()
  const controller = new AbortController()
  controller.abort(new Error('operator cancelled'))
  const aborted = await attempt({
    project: abortProject,
    attemptId: 'aborted',
    signal: controller.signal,
  })
  assert.equal(aborted.status, 'aborted')
})
