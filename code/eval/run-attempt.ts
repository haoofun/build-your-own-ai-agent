import type Anthropic from '@anthropic-ai/sdk'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  runAgent,
  type BeforeToolCall,
  type BeforeToolCallResult,
  type ToolCallContext,
} from '../src/agent.js'
import type { CompactionConfig } from '../src/compaction.js'
import { truncateToolCallResult } from '../src/context.js'
import { createNodeEnv } from '../src/env.js'
import {
  createAnthropicCallModel,
  type CallModel,
  type ModelRequest,
  type ModelResponse,
} from '../src/model.js'
import { approvalKey } from '../src/permission.js'
import {
  buildSystemPrompt,
  contextUpdateBlocks,
  readContextSnapshot,
} from '../src/system.js'
import type { ApprovalRecord } from '../src/terminal-approval.js'
import type { Tool } from '../src/tools.js'
import {
  addModelUsage,
  emptyUsage,
  type Usage,
} from '../src/usage.js'
import {
  InvalidTaskError,
  loadTask,
  sha256,
} from './manifest.js'
import { runOracles } from './oracles.js'
import {
  estimateEvalCostUsd,
  loadPricingSnapshot,
  type PricingSnapshot,
} from './pricing.js'
import {
  recordAgentEvent,
  type AttemptRecord,
  type EvalConfig,
  type StructuredTranscript,
} from './types.js'

const execFileAsync = promisify(execFile)

const DEFAULT_EVAL_COMPACTION: CompactionConfig = {
  contextWindow: 200_000,
  reserveTokens: 24_000,
  keepRecentTokens: 16_000,
}

type AttemptDependencies = {
  client: Anthropic
  countInputTokens: Parameters<typeof runAgent>[0]['countInputTokens']
  createTools(options: {
    cwd: string
    features: EvalConfig['features']
    callModel: CallModel
    signal: AbortSignal
  }): Promise<{ tools: Tool[]; close(): Promise<void>; readPinned?(): Promise<Anthropic.MessageParam[]> }>
  callModel?: CallModel
  metadata?: { gitSha: string; sdkVersion: string }
  now?: () => Date
}

function settledTokens(usage: Usage): number {
  return usage.inputTokens +
    usage.outputTokens +
    usage.cacheReadInputTokens +
    usage.cacheCreationInputTokens
}

function safeEnvironment(workspace: string): NodeJS.ProcessEnv {
  const copy = (name: string) =>
    process.env[name] === undefined ? {} : { [name]: process.env[name] }
  return {
    ...copy('PATH'),
    ...copy('LANG'),
    ...copy('LC_ALL'),
    ...copy('TZ'),
    HOME: path.join(workspace, '.home'),
    npm_config_cache: path.join(workspace, '.npm-cache'),
    CI: '1',
  }
}

async function applyRecordedApproval(
  context: ToolCallContext,
  signal: AbortSignal,
  options: {
    env: ReturnType<typeof createNodeEnv>
    policy: EvalConfig['approvalPolicy']
    records: ApprovalRecord[]
    now: () => Date
  },
): Promise<BeforeToolCallResult> {
  signal.throwIfAborted()
  const request = context.approval
  if (!request) {
    return { action: 'continue' }
  }
  const decision = options.policy === 'allow_all_recorded'
    ? 'once' as const
    : 'deny' as const
  options.records.push({
    key: approvalKey(request.scope, options.env),
    description: request.description,
    decision,
    source: 'non_interactive',
    at: options.now().toISOString(),
  })
  return decision === 'deny'
    ? {
        action: 'block',
        reason: `Permission denied by eval policy for ${request.description}.`,
      }
    : { action: 'continue' }
}

function failedAttemptRecord(
  options: {
    attemptId: string
    manifestPath: string
    config: EvalConfig
    configRaw: string
  },
  startedAt: string,
  finishedAt: string,
  error: unknown,
  context: {
    usageDelta: Usage
    pricing?: Awaited<ReturnType<typeof loadPricingSnapshot>>
    task?: Awaited<ReturnType<typeof loadTask>>
    gitSha?: string
    sdkVersion?: string
    timedOut: boolean
    operatorAborted: boolean
  },
): AttemptRecord {
  const message = error instanceof Error ? error.message : String(error)
  const cost = context.pricing
    ? estimateEvalCostUsd(context.usageDelta, context.pricing.snapshot)
    : 0
  return {
    schemaVersion: 1,
    attemptId: options.attemptId,
    taskId: context.task?.manifest.id ?? path.basename(options.manifestPath, '.json'),
    taskVersion: context.task?.manifest.taskVersion ?? 'unavailable',
    taskManifestSha256: context.task?.manifestSha256 ?? 'unavailable',
    fixtureSha256: context.task?.fixtureSha256 ?? 'unavailable',
    configName: options.config.name,
    configSha256: sha256(options.configRaw),
    status: context.timedOut
      ? 'timeout'
      : context.operatorAborted
        ? 'aborted'
        : error instanceof InvalidTaskError
          ? 'invalid_task'
          : 'infra_error',
    usageDelta: context.usageDelta,
    estimatedCostUsd: cost,
    startedAt,
    finishedAt,
    metadata: {
      gitSha: context.gitSha ?? 'unavailable',
      model: options.config.model,
      temperature: options.config.temperature,
      anthropicSdkVersion: context.sdkVersion ?? 'unavailable',
      node: process.version,
      os: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      pricingSnapshot: options.config.pricingSnapshot,
      pricingSnapshotSha256: context.pricing?.sha256 ?? 'unavailable',
    },
    oracleResults: [],
    error: message,
  }
}

async function callModelWithBudget(
  base: CallModel,
  request: ModelRequest,
  config: EvalConfig,
  pricing: PricingSnapshot,
  meter: { usageDelta: Usage; providerError?: string },
): Promise<ModelResponse> {
  if (
    settledTokens(meter.usageDelta) >= config.maxSettledTokens ||
    estimateEvalCostUsd(meter.usageDelta, pricing) >= config.maxUsd
  ) {
    throw new Error('EVAL_BUDGET_GATE')
  }
  try {
    const response = await base(request)
    addModelUsage(meter.usageDelta, response.usage)
    return response
  } catch (error) {
    if (!(error instanceof Error && error.message === 'EVAL_BUDGET_GATE')) {
      meter.providerError = error instanceof Error
        ? error.message
        : String(error)
    }
    throw error
  }
}

async function packageVersion(
  projectRoot: string,
  packageName: string,
): Promise<string> {
  const file = path.join(
    projectRoot,
    'node_modules',
    ...packageName.split('/'),
    'package.json',
  )
  const value = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown }
  if (typeof value.version !== 'string') throw new Error(`No version for ${packageName}`)
  return value.version
}

export async function runAttempt(options: {
  projectRoot: string
  manifestPath: string
  config: EvalConfig
  configRaw: string
  attemptId: string
  outputDirectory: string
  signal: AbortSignal
  dependencies: AttemptDependencies
}): Promise<AttemptRecord> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(options.attemptId)) throw new Error('Unsafe attempt id')
  const now = options.dependencies.now ?? (() => new Date())
  const startedAt = now().toISOString()
  const attemptDirectory = path.join(options.outputDirectory, options.attemptId)
  await mkdir(attemptDirectory, { recursive: false })

  const transcript: StructuredTranscript = { prompt: '', messages: [], events: [], approvals: [] }
  let temporaryRoot: string | undefined
  let task: Awaited<ReturnType<typeof loadTask>> | undefined
  let pricing: Awaited<ReturnType<typeof loadPricingSnapshot>> | undefined
  let gitSha: string | undefined
  let sdkVersion: string | undefined
  const meter = {
    usageDelta: emptyUsage(),
    providerError: undefined as string | undefined,
  }
  let ownedTools: Awaited<ReturnType<AttemptDependencies['createTools']>> | undefined
  let timedOut = false
  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timedOut = true
    timeoutController.abort(new Error('Eval attempt timed out'))
  }, options.config.timeoutMs)
  timer.unref()
  const signal = AbortSignal.any([
    options.signal,
    timeoutController.signal,
  ])

  const closeOwnedTools = async () => {
    const current = ownedTools
    ownedTools = undefined
    if (current) await current.close()
  }

  try {
    signal.throwIfAborted()
    task = await loadTask({
      manifestPath: options.manifestPath,
      controlledRoots: [
        path.join(options.projectRoot, 'practice'),
        path.join(options.projectRoot, 'eval', 'fixtures'),
      ],
    })
    transcript.prompt = task.manifest.prompt
    temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'byoaa-eval-'))
    const workspace = path.join(temporaryRoot, 'workspace')
    await cp(task.fixture, workspace, { recursive: true, verbatimSymlinks: true })
    const processEnv = safeEnvironment(workspace)
    await mkdir(processEnv.HOME!, { recursive: true })
    await mkdir(processEnv.npm_config_cache!, { recursive: true })

    const metadata = options.dependencies.metadata
    const [loadedGitSha, loadedSdkVersion, loadedPricing] = await Promise.all([
      metadata
        ? Promise.resolve(metadata.gitSha)
        : execFileAsync('git', ['rev-parse', 'HEAD'], {
            cwd: options.projectRoot,
          }).then((result) => result.stdout.trim()),
      metadata
        ? Promise.resolve(metadata.sdkVersion)
        : packageVersion(options.projectRoot, '@anthropic-ai/sdk'),
      loadPricingSnapshot(
        path.resolve(options.projectRoot, options.config.pricingSnapshot),
        options.config.model,
      ),
    ])
    gitSha = loadedGitSha
    sdkVersion = loadedSdkVersion
    pricing = loadedPricing

    const env = createNodeEnv({ cwd: workspace, processEnv })
    const approvals = transcript.approvals
    const recordedApproval = {
      env,
      policy: options.config.approvalPolicy,
      records: approvals,
      now,
    }
    const beforeToolCall: BeforeToolCall = (context, currentSignal) =>
      applyRecordedApproval(
        context,
        currentSignal,
        recordedApproval,
      )
    const runtime = {
      cwd: workspace,
      platform: process.platform,
      shell: processEnv.SHELL ?? '(not inherited)',
      localDate: startedAt.slice(0, 10),
      timeZone: 'UTC',
    }
    // system 不含 workspace 路径，attempt 之间共享同一条缓存条目。
    const system = buildSystemPrompt()
    const contextSnapshot = await readContextSnapshot(
      env, runtime, signal,
    )
    const contextMessage = {
      role: 'user' as const,
      content: contextUpdateBlocks(undefined, contextSnapshot),
    }
    const baseCallModel = options.dependencies.callModel ??
      createAnthropicCallModel({
        client: options.dependencies.client,
        model: options.config.model,
        maxTokens: options.config.maxTokensPerRequest,
        temperature: options.config.temperature,
      })
    async function trackedCallModel(
      request: ModelRequest,
    ): Promise<ModelResponse> {
      return await callModelWithBudget(
        baseCallModel,
        request,
        options.config,
        loadedPricing.snapshot,
        meter,
      )
    }
    ownedTools = await options.dependencies.createTools({
      cwd: workspace,
      features: options.config.features,
      callModel: trackedCallModel,
      signal,
    })
    const events = transcript.events
    const agentOptions = {
      messages: [
        contextMessage,
        { role: 'user' as const, content: task.manifest.prompt },
      ],
      system,
      callModel: trackedCallModel,
      countInputTokens: options.dependencies.countInputTokens,
      tools: ownedTools.tools,
      env,
      signal,
      maxTurns: options.config.maxTurns,
      beforeToolCall,
      afterToolCall: truncateToolCallResult,
      onEvent: (event: import('../src/agent.js').AgentEvent) => events.push(recordAgentEvent(event)),
    }
    const run = options.config.features.compaction
      ? await runAgent({ ...agentOptions,
          compaction: options.config.compaction ?? DEFAULT_EVAL_COMPACTION,
          rootTask: task.manifest.prompt,
          readPinned: async () => [contextMessage, ...await (ownedTools?.readPinned?.() ?? Promise.resolve([]))],
        })
      : await runAgent(agentOptions)

    transcript.messages = run.messages
    // Task Tool 必须使用 createTools 收到的 trackedCallModel；因此 parent、
    // compaction 与 child 的每次模型调用都经过同一个 meter。
    assert.deepEqual(meter.usageDelta, run.usageDelta)
    await closeOwnedTools()


    // run 的取消信号已经 abort 后不能再交给 exit-code oracle；否则一个真正的
    // timeout 会在写 transcript 前再次抛错，只留下 attempt.json。已取消的 run
    // 不判 oracle；正常 run 则用独立的短超时收口 oracle 自身。
    const runWasAborted = timedOut || options.signal.aborted || run.reason === 'aborted'
    const oracleResults = runWasAborted
      ? []
      : await runOracles(task.manifest.oracles, {
          cwd: workspace,
          env: processEnv,
          signal: AbortSignal.timeout(Math.min(30_000, options.config.timeoutMs)),
          transcript,
        })
    const overBudget =
      settledTokens(run.usageDelta) > options.config.maxSettledTokens ||
      estimateEvalCostUsd(run.usageDelta, pricing.snapshot) > options.config.maxUsd ||
      (
        run.reason === 'failed' &&
        run.error.message === 'EVAL_BUDGET_GATE'
      )
    const status = timedOut
      ? 'timeout'
      : options.signal.aborted || run.reason === 'aborted'
        ? 'aborted'
        : meter.providerError
          ? 'infra_error'
          : overBudget
            ? 'budget_exceeded'
            : run.reason === 'done' && oracleResults.every((item) => item.passed)
              ? 'pass'
              : 'fail'

    const record: AttemptRecord = {
      schemaVersion: 1,
      attemptId: options.attemptId,
      taskId: task.manifest.id,
      taskVersion: task.manifest.taskVersion,
      taskManifestSha256: task.manifestSha256,
      fixtureSha256: task.fixtureSha256,
      configName: options.config.name,
      configSha256: sha256(options.configRaw),
      status,
      runReason: run.reason,
      usageDelta: run.usageDelta,
      estimatedCostUsd: estimateEvalCostUsd(run.usageDelta, pricing.snapshot),
      startedAt,
      finishedAt: now().toISOString(),
      metadata: {
        gitSha: gitSha!,
        model: options.config.model,
        temperature: options.config.temperature,
        anthropicSdkVersion: sdkVersion!,
        node: process.version,
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        pricingSnapshot: options.config.pricingSnapshot,
        pricingSnapshotSha256: pricing.sha256,
      },
      oracleResults,
      ...(run.reason === 'failed'
        ? { error: `${run.error.code}: ${run.error.message}` }
        : {}),
    }
    await Promise.all([
      writeFile(path.join(attemptDirectory, 'attempt.json'), `${JSON.stringify(record, null, 2)}\n`),
      writeFile(path.join(attemptDirectory, 'transcript.json'), `${JSON.stringify(transcript, null, 2)}\n`),
      writeFile(path.join(attemptDirectory, 'oracle.json'), `${JSON.stringify(oracleResults, null, 2)}\n`),
    ])
    return record
  } catch (error) {
    let finalError = error
    try {
      await closeOwnedTools()
    } catch (closeError) {
      finalError = new AggregateError(
        [error, closeError],
        'Attempt and tool cleanup both failed',
      )
    }
    const record = failedAttemptRecord(
      options,
      startedAt,
      now().toISOString(),
      finalError,
      {
        // 若 harness 在 run 外层失败，meter 仍覆盖所有已经结算的
        // parent / compaction / child 调用。
        usageDelta: meter.usageDelta,
        pricing,
        task,
        gitSha,
        sdkVersion,
        timedOut,
        operatorAborted: options.signal.aborted && !timedOut,
      },
    )
    await Promise.all([
      writeFile(path.join(attemptDirectory, 'attempt.json'), `${JSON.stringify(record, null, 2)}\n`),
      writeFile(path.join(attemptDirectory, 'transcript.json'), `${JSON.stringify(transcript, null, 2)}\n`),
      writeFile(path.join(attemptDirectory, 'oracle.json'), '[]\n'),
    ])
    return record
  } finally {
    clearTimeout(timer)
    await closeOwnedTools().catch(() => {})
    if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true })
  }
}
