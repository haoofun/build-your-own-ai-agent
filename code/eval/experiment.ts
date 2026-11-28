import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  loadTask,
  parseEvalConfig,
  sha256,
} from './manifest.js'
import type {
  AttemptRecord,
  EvalConfig,
  TaskStratum,
} from './types.js'

export type ConfigKey = 'A' | 'B' | 'C'

const execFileAsync = promisify(execFile)
const CONFIG_KEYS = ['A', 'B', 'C'] as const
const STRATA = ['long-context', 'multi-step', 'general'] as const
const METRICS = [
  'pass_rate_wilson_95',
  'settled_tokens_median_iqr',
  'usd_median_iqr',
  'paired_win_loss_tie',
] as const

export type FrozenExperimentPlan = {
  schemaVersion: 1
  planId: string
  createdAt: string
  repetitions: number
  seed: number
  maxExperimentUsd: number
  worstCaseUsd: number
  repository: {
    gitSha: string
    pricingSnapshotPath: string
    pricingSnapshotSha256: string
  }
  tasks: Array<{
    id: string
    taskVersion: string
    stratum: TaskStratum
    manifestPath: string
    manifestSha256: string
    fixtureSha256: string
  }>
  configs: Array<{
    key: ConfigKey
    path: string
    sha256: string
  }>
  comparisons: Array<{
    left: ConfigKey
    right: ConfigKey
  }>
  metrics: readonly [
    'pass_rate_wilson_95',
    'settled_tokens_median_iqr',
    'usd_median_iqr',
    'paired_win_loss_tie',
  ]
}

export type ScheduledAttempt = {
  pairId: string
  taskId: string
  taskVersion: string
  taskStratum: TaskStratum
  repetition: number
  configKey: ConfigKey
  configPath: string
  attemptId: string
}

export type ExperimentAttempt = ScheduledAttempt & {
  record: AttemptRecord
}

export type ExperimentRecord = {
  schemaVersion: 1
  plan: FrozenExperimentPlan
  planSha256: string
  status: 'running' | 'complete' | 'aborted' | 'budget_exceeded' | 'infra_error'
  attempts: ExperimentAttempt[]
  settledCostUsd: number
  error?: string
}

function ascii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function withoutAblation(config: EvalConfig) {
  return {
    schemaVersion: config.schemaVersion,
    model: config.model,
    temperature: config.temperature,
    compaction: config.compaction,
    maxTurns: config.maxTurns,
    maxTokensPerRequest: config.maxTokensPerRequest,
    timeoutMs: config.timeoutMs,
    maxSettledTokens: config.maxSettledTokens,
    maxUsd: config.maxUsd,
    approvalPolicy: config.approvalPolicy,
    pricingSnapshot: config.pricingSnapshot,
  }
}

export function assertIncrementalAblation(configs: Record<ConfigKey, EvalConfig>): void {
  for (const key of ['B', 'C'] as const) {
    assert.deepStrictEqual(
      withoutAblation(configs[key]),
      withoutAblation(configs.A),
      `${key} changes fields outside the ablation features`,
    )
  }
  const expected = {
    A: { compaction: false, todo: false },
    B: { compaction: true, todo: false },
    C: { compaction: true, todo: true },
  } as const
  for (const key of ['A', 'B', 'C'] as const) {
    assert.deepStrictEqual(configs[key].features, expected[key], `Invalid ${key} feature increment`)
  }
}

function createSeededRandom(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value += 0x6d2b79f5
    let result = value
    result = Math.imul(result ^ (result >>> 15), result | 1)
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61)
    return ((result ^ (result >>> 14)) >>> 0) / 4_294_967_296
  }
}

function shuffle<T>(values: readonly T[], next: () => number): T[] {
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

export function buildSchedule(plan: FrozenExperimentPlan): ScheduledAttempt[] {
  const next = createSeededRandom(plan.seed)
  const blocks = plan.tasks.flatMap((task) =>
    Array.from({ length: plan.repetitions }, (_, index) => ({
      task,
      repetition: index + 1,
    })),
  )
  return shuffle(blocks, next).flatMap(({ task, repetition }) => {
    const pairId = `${task.id}--r${String(repetition).padStart(2, '0')}`
    return shuffle(plan.configs, next).map((config) => ({
      pairId,
      taskId: task.id,
      taskVersion: task.taskVersion,
      taskStratum: task.stratum,
      repetition,
      configKey: config.key,
      configPath: config.path,
      attemptId: `${pairId}--${config.key}`,
    }))
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function projectPath(projectRoot: string, relative: string): string {
  if (relative === '' || path.isAbsolute(relative)) throw new Error(`Unsafe path: ${relative}`)
  const root = path.resolve(projectRoot)
  const absolute = path.resolve(root, relative)
  if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error(`Path escapes project: ${relative}`)
  return absolute
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function parseFrozenPlan(value: unknown, projectRoot: string): FrozenExperimentPlan {
  if (!isRecord(value) || value.schemaVersion !== 1 ||
    typeof value.planId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value.planId) ||
    typeof value.createdAt !== 'string' || !Number.isSafeInteger(value.repetitions) ||
    Number(value.repetitions) < 2 || !Number.isSafeInteger(value.seed) ||
    typeof value.maxExperimentUsd !== 'number' || value.maxExperimentUsd <= 0 ||
    typeof value.worstCaseUsd !== 'number' || value.worstCaseUsd <= 0 ||
    value.worstCaseUsd > value.maxExperimentUsd || !isRecord(value.repository) ||
    typeof value.repository.gitSha !== 'string' || !/^[a-f0-9]{40,64}$/.test(value.repository.gitSha) ||
    typeof value.repository.pricingSnapshotPath !== 'string' ||
    !isSha256(value.repository.pricingSnapshotSha256) ||
    !Array.isArray(value.tasks) || value.tasks.length === 0 ||
    !Array.isArray(value.configs) || value.configs.length !== 3 ||
    !Array.isArray(value.comparisons) || !Array.isArray(value.metrics)) {
    throw new Error('Invalid frozen experiment plan')
  }
  projectPath(projectRoot, value.repository.pricingSnapshotPath)
  const ids = new Set<string>()
  for (const task of value.tasks) {
    if (!isRecord(task) || typeof task.id !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]*$/.test(task.id) || ids.has(task.id) ||
      typeof task.taskVersion !== 'string' ||
      !STRATA.includes(task.stratum as typeof STRATA[number]) ||
      typeof task.manifestPath !== 'string' || !isSha256(task.manifestSha256) ||
      !isSha256(task.fixtureSha256)) throw new Error('Invalid frozen task')
    ids.add(task.id)
    projectPath(projectRoot, task.manifestPath)
  }
  const keys = value.configs.map((config) => isRecord(config) ? config.key : undefined).sort()
  assert.deepStrictEqual(keys, [...CONFIG_KEYS])
  for (const config of value.configs) {
    if (!isRecord(config) || !CONFIG_KEYS.includes(config.key as ConfigKey) ||
      typeof config.path !== 'string' || !isSha256(config.sha256)) {
      throw new Error('Invalid frozen config')
    }
    projectPath(projectRoot, config.path)
  }
  assert.deepStrictEqual(value.comparisons, [
    { left: 'A', right: 'B' },
    { left: 'B', right: 'C' },
  ])
  assert.deepStrictEqual(value.metrics, [...METRICS])
  return value as FrozenExperimentPlan
}

async function gitState(projectRoot: string): Promise<{ sha: string; dirty: string[] }> {
  const [sha, top, status] = await Promise.all([
    execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot }),
    execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: projectRoot }),
    execFileAsync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: projectRoot }),
  ])
  const records = status.stdout.split('\0').filter(Boolean)
  const dirty: string[] = []
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!
    dirty.push(path.resolve(top.stdout.trim(), record.slice(3)))
    if (record.slice(0, 2).includes('R') || record.slice(0, 2).includes('C')) index++
  }
  return { sha: sha.stdout.trim(), dirty }
}

function isWithin(target: string, allowed: string): boolean {
  return target === allowed || target.startsWith(`${allowed}${path.sep}`)
}

async function assertRepositoryState(options: {
  projectRoot: string
  expectedSha?: string
  allowedDirty?: string[]
}): Promise<string> {
  const state = await gitState(options.projectRoot)
  if (options.expectedSha && state.sha !== options.expectedSha) throw new Error('Git SHA changed')
  const allowed = (options.allowedDirty ?? []).map((item) => path.resolve(item))
  const unexpected = state.dirty.filter((relative) => {
    const absolute = path.resolve(options.projectRoot, relative)
    return !allowed.some((entry) => isWithin(absolute, entry))
  })
  if (unexpected.length > 0) throw new Error(`Dirty worktree: ${unexpected.join(', ')}`)
  return state.sha
}

export async function verifyFrozenEnvironment(options: {
  projectRoot: string
  plan: FrozenExperimentPlan
  allowedDirty: string[]
}): Promise<void> {
  await assertRepositoryState({
    projectRoot: options.projectRoot,
    expectedSha: options.plan.repository.gitSha,
    allowedDirty: options.allowedDirty,
  })
  const pricingRaw = await readFile(
    projectPath(options.projectRoot, options.plan.repository.pricingSnapshotPath),
    'utf8',
  )
  if (sha256(pricingRaw) !== options.plan.repository.pricingSnapshotSha256) {
    throw new Error('Pricing snapshot changed')
  }
}

export async function prepareExperiment(options: {
  projectRoot: string
  outputPath: string
  repetitions: number
  seed: number
  maxExperimentUsd: number
  now?: () => Date
}): Promise<FrozenExperimentPlan> {
  if (!Number.isSafeInteger(options.repetitions) || options.repetitions < 2) {
    throw new Error('repetitions must be an integer >= 2')
  }
  if (!Number.isFinite(options.maxExperimentUsd) || options.maxExperimentUsd <= 0) {
    throw new Error('maxExperimentUsd must be positive')
  }
  const gitSha = await assertRepositoryState({ projectRoot: options.projectRoot })
  projectPath(options.projectRoot, path.relative(options.projectRoot, options.outputPath))
  const taskDirectory = path.join(options.projectRoot, 'eval', 'tasks')
  const manifestPaths = (await readdir(taskDirectory))
    .filter((name) => name.endsWith('.json'))
    .sort(ascii)
    .map((name) => path.join(taskDirectory, name))
  const tasks = []
  for (const manifestPath of manifestPaths) {
    const loaded = await loadTask({
      manifestPath,
      controlledRoots: [
        path.join(options.projectRoot, 'practice'),
        path.join(options.projectRoot, 'eval', 'fixtures'),
      ],
    })
    tasks.push({
      id: loaded.manifest.id,
      taskVersion: loaded.manifest.taskVersion,
      stratum: loaded.manifest.stratum,
      manifestPath: path.relative(options.projectRoot, manifestPath),
      manifestSha256: loaded.manifestSha256,
      fixtureSha256: loaded.fixtureSha256,
    })
  }
  if (new Set(tasks.map((task) => task.id)).size !== tasks.length) {
    throw new Error('task ids must be unique')
  }
  if (new Set(tasks.map((task) => task.stratum)).size !== 3) {
    throw new Error('task set must contain long-context, multi-step, and general strata')
  }

  const configPaths: Record<ConfigKey, string> = {
    A: 'eval/configs/A-no-compaction.json',
    B: 'eval/configs/B-compaction.json',
    C: 'eval/configs/C-compaction-todo.json',
  }
  const configs = {} as Record<ConfigKey, EvalConfig>
  const frozenConfigs: FrozenExperimentPlan['configs'] = []
  for (const key of ['A', 'B', 'C'] as const) {
    const raw = await readFile(path.join(options.projectRoot, configPaths[key]), 'utf8')
    configs[key] = parseEvalConfig(JSON.parse(raw))
    frozenConfigs.push({ key, path: configPaths[key], sha256: sha256(raw) })
  }
  assertIncrementalAblation(configs)

  const pricingSnapshotPath = configs.A.pricingSnapshot
  const pricingRaw = await readFile(projectPath(options.projectRoot, pricingSnapshotPath), 'utf8')
  const worstCaseUsd = tasks.length * options.repetitions * CONFIG_KEYS.reduce(
    (sum, key) => sum + configs[key].maxUsd,
    0,
  )
  if (worstCaseUsd > options.maxExperimentUsd) {
    throw new Error(
      `Sum of attempt soft caps $${worstCaseUsd.toFixed(2)} exceeds experiment cap ` +
      `$${options.maxExperimentUsd.toFixed(2)}`,
    )
  }

  const plan: FrozenExperimentPlan = {
    schemaVersion: 1,
    planId: `ablation-v1-${gitSha.slice(0, 12)}-${String(options.seed)}`,
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    repetitions: options.repetitions,
    seed: options.seed,
    maxExperimentUsd: options.maxExperimentUsd,
    worstCaseUsd,
    repository: {
      gitSha,
      pricingSnapshotPath,
      pricingSnapshotSha256: sha256(pricingRaw),
    },
    tasks,
    configs: frozenConfigs,
    comparisons: [
      { left: 'A', right: 'B' },
      { left: 'B', right: 'C' },
    ],
    metrics: [
      'pass_rate_wilson_95',
      'settled_tokens_median_iqr',
      'usd_median_iqr',
      'paired_win_loss_tie',
    ],
  }
  await mkdir(path.dirname(options.outputPath), { recursive: true })
  await writeFile(
    options.outputPath,
    `${JSON.stringify(plan, null, 2)}\n`,
    { flag: 'wx' },
  )
  return plan
}

export async function verifyFrozenPlan(
  projectRoot: string,
  plan: FrozenExperimentPlan,
  allowedDirty: string[],
): Promise<Record<ConfigKey, { config: EvalConfig; raw: string }>> {
  await verifyFrozenEnvironment({ projectRoot, plan, allowedDirty })
  const configs = {} as Record<ConfigKey, { config: EvalConfig; raw: string }>
  for (const frozen of plan.configs) {
    const raw = await readFile(path.join(projectRoot, frozen.path), 'utf8')
    if (sha256(raw) !== frozen.sha256) throw new Error(`Config changed: ${frozen.key}`)
    configs[frozen.key] = { config: parseEvalConfig(JSON.parse(raw)), raw }
  }
  assertIncrementalAblation({
    A: configs.A.config,
    B: configs.B.config,
    C: configs.C.config,
  })
  const expectedWorstCase = plan.tasks.length * plan.repetitions * CONFIG_KEYS.reduce(
    (sum, key) => sum + configs[key].config.maxUsd,
    0,
  )
  if (expectedWorstCase !== plan.worstCaseUsd || expectedWorstCase > plan.maxExperimentUsd) {
    throw new Error('Frozen experiment budget no longer matches configs')
  }
  for (const frozen of plan.tasks) {
    const loaded = await loadTask({
      manifestPath: path.join(projectRoot, frozen.manifestPath),
      controlledRoots: [
        path.join(projectRoot, 'practice'),
        path.join(projectRoot, 'eval', 'fixtures'),
      ],
    })
    if (
      loaded.manifest.id !== frozen.id ||
      loaded.manifest.taskVersion !== frozen.taskVersion ||
      loaded.manifestSha256 !== frozen.manifestSha256 ||
      loaded.fixtureSha256 !== frozen.fixtureSha256
    ) {
      throw new Error(`Task changed after freeze: ${frozen.id}`)
    }
  }
  return configs
}

export function planHash(raw: string): string {
  return sha256(raw)
}
