const CONFIG_KEYS = ['A', 'B', 'C'] as const

import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { sha256 } from './manifest.js'
import type {
  ConfigKey,
  ExperimentAttempt,
  ExperimentRecord,
} from './experiment.js'

const CAPABILITY_STATUSES = new Set([
  'pass', 'fail', 'timeout', 'budget_exceeded',
])

function settledTokens(attempt: ExperimentAttempt): number {
  const usage = attempt.record.usageDelta
  return usage.inputTokens + usage.outputTokens +
    usage.cacheReadInputTokens + usage.cacheCreationInputTokens
}

// 合并成一个 input 总数会把「缓存热度」藏起来：同一份能力换个执行顺序
// 成本就不同，而读者看不出差别来自 cache 而不是 agent。
function cacheReadTokens(attempt: ExperimentAttempt): number {
  return attempt.record.usageDelta.cacheReadInputTokens
}

function cacheCreationTokens(attempt: ExperimentAttempt): number {
  return attempt.record.usageDelta.cacheCreationInputTokens
}

function quantile(values: number[], probability: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const position = (sorted.length - 1) * probability
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const fraction = position - lower
  return sorted[lower] + (sorted[upper] - sorted[lower]) * fraction
}

export function wilson95(passes: number, total: number): [number, number] | null {
  if (total === 0) return null
  const z = 1.959963984540054
  const observed = passes / total
  const denominator = 1 + (z * z) / total
  const center = (observed + (z * z) / (2 * total)) / denominator
  const margin = z * Math.sqrt(
    (observed * (1 - observed) / total) +
    (z * z) / (4 * total * total),
  ) / denominator
  return [Math.max(0, center - margin), Math.min(1, center + margin)]
}

function summarize(attempts: ExperimentAttempt[]) {
  const eligible = attempts.filter((attempt) =>
    CAPABILITY_STATUSES.has(attempt.record.status),
  )
  const passes = eligible.filter((attempt) => attempt.record.status === 'pass').length
  const tokens = eligible.map(settledTokens)
  const cacheRead = eligible.map(cacheReadTokens)
  const cacheCreation = eligible.map(cacheCreationTokens)
  const costs = eligible.map((attempt) => attempt.record.estimatedCostUsd)
  return {
    attempts: attempts.length,
    eligible: eligible.length,
    passes,
    passRate: eligible.length === 0 ? null : passes / eligible.length,
    interval95: wilson95(passes, eligible.length),
    tokens: {
      q1: quantile(tokens, 0.25),
      median: quantile(tokens, 0.5),
      q3: quantile(tokens, 0.75),
    },
    cacheReadTokens: { median: quantile(cacheRead, 0.5) },
    cacheCreationTokens: { median: quantile(cacheCreation, 0.5) },
    usd: {
      q1: quantile(costs, 0.25),
      median: quantile(costs, 0.5),
      q3: quantile(costs, 0.75),
    },
    excluded: attempts.length - eligible.length,
  }
}

function paired(
  attempts: ExperimentAttempt[],
  left: ConfigKey,
  right: ConfigKey,
) {
  const byPair = new Map<string, Partial<Record<ConfigKey, ExperimentAttempt>>>()
  for (const attempt of attempts) {
    const entry = byPair.get(attempt.pairId) ?? {}
    if (entry[attempt.configKey]) {
      throw new Error(`Duplicate ${attempt.configKey} in pair ${attempt.pairId}`)
    }
    entry[attempt.configKey] = attempt
    byPair.set(attempt.pairId, entry)
  }
  let wins = 0
  let losses = 0
  let ties = 0
  let eligiblePairs = 0
  let excludedPairs = 0
  const tokenDelta: number[] = []
  const usdDelta: number[] = []
  for (const pair of byPair.values()) {
    const a = pair[left]
    const b = pair[right]
    if (!a || !b ||
      !CAPABILITY_STATUSES.has(a.record.status) ||
      !CAPABILITY_STATUSES.has(b.record.status)) {
      excludedPairs += 1
      continue
    }
    eligiblePairs += 1
    const leftPass = a.record.status === 'pass'
    const rightPass = b.record.status === 'pass'
    if (!leftPass && rightPass) wins += 1
    else if (leftPass && !rightPass) losses += 1
    else ties += 1
    tokenDelta.push(settledTokens(b) - settledTokens(a))
    usdDelta.push(b.record.estimatedCostUsd - a.record.estimatedCostUsd)
  }
  return {
    left, right, wins, losses, ties, eligiblePairs, excludedPairs,
    medianTokenDelta: quantile(tokenDelta, 0.5),
    medianUsdDelta: quantile(usdDelta, 0.5),
  }
}

function csvCell(value: unknown): string {
  return `"${String(value).replaceAll('"', '""')}"`
}

function show(value: number | null, digits = 3): string {
  return value === null ? 'n/a' : value.toFixed(digits)
}

function markdownSummary(
  planId: string,
  status: ExperimentRecord['status'],
  attempts: { completed: number; planned: number },
  groups: Array<ReturnType<typeof summarize> & { configKey: ConfigKey; stratum: string }>,
  comparisons: Array<ReturnType<typeof paired> & { stratum: string }>,
): string {
  const lines = [
    `# Experiment ${planId}`,
    '',
    `Status: ${status}; attempts: ${attempts.completed}/${attempts.planned}.`,
    '',
    '| config | stratum | pass / eligible | 95% interval | token IQR | USD IQR | excluded |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...groups.map((group) => {
      const interval = group.interval95
      return `| ${group.configKey} | ${group.stratum} | ${group.passes}/${group.eligible} | ` +
        `${interval ? `${show(interval[0])}–${show(interval[1])}` : 'n/a'} | ` +
        `${show(group.tokens.q1, 0)}–${show(group.tokens.q3, 0)} | ` +
        `${show(group.usd.q1)}–${show(group.usd.q3)} | ${group.excluded} |`
    }),
    '',
    '| comparison | stratum | win / loss / tie | eligible / excluded | median Δtoken | median ΔUSD |',
    '|---|---|---:|---:|---:|---:|',
    ...comparisons.map((item) =>
      `| ${item.left}→${item.right} | ${item.stratum} | ${item.wins}/${item.losses}/${item.ties} | ` +
      `${item.eligiblePairs}/${item.excludedPairs} | ${show(item.medianTokenDelta, 0)} | ` +
      `${show(item.medianUsdDelta)} |`,
    ),
    '',
    '> 方向不预设；必须结合区间、配对转换和成本分布解释。',
    '',
  ]
  return lines.join('\n')
}

export async function writeReport(experimentPath: string): Promise<void> {
  const raw = await readFile(experimentPath, 'utf8')
  const experiment = JSON.parse(raw) as ExperimentRecord
  if (experiment.status === 'running') throw new Error('Experiment is still running')
  const directory = path.dirname(experimentPath)
  const planRaw = await readFile(path.join(directory, 'experiment-plan.json'), 'utf8')
  assert.equal(sha256(planRaw), experiment.planSha256, 'Frozen plan hash changed')
  assert.deepStrictEqual(JSON.parse(planRaw), experiment.plan)
  const groups = []
  for (const configKey of ['A', 'B', 'C'] as const) {
    const selected = experiment.attempts.filter((item) => item.configKey === configKey)
    groups.push({ configKey, stratum: 'all', ...summarize(selected) })
    for (const stratum of ['long-context', 'multi-step', 'general'] as const) {
      groups.push({
        configKey,
        stratum,
        ...summarize(selected.filter((item) => item.taskStratum === stratum)),
      })
    }
  }
  const comparisons = experiment.plan.comparisons.flatMap(({ left, right }) => [
    { stratum: 'all', ...paired(experiment.attempts, left, right) },
    ...(['long-context', 'multi-step', 'general'] as const).map((stratum) => ({
      stratum,
      ...paired(
        experiment.attempts.filter((item) => item.taskStratum === stratum),
        left,
        right,
      ),
    })),
  ])
  const csv = [
    ['pair_id', 'task', 'stratum', 'repetition', 'config', 'status', 'tokens', 'usd'],
    ...experiment.attempts.map((item) => [
      item.pairId,
      item.taskId,
      item.taskStratum,
      item.repetition,
      item.configKey,
      item.record.status,
      settledTokens(item),
      item.record.estimatedCostUsd,
    ]),
  ].map((row) => row.map(csvCell).join(',')).join('\n') + '\n'
  const summary = {
    evidenceKind: 'live-model-experiment',
    budgetNote: 'maxUsd and worstCaseUsd are soft caps; an in-flight request can overshoot. These numbers are not hard spending guarantees.',
    planId: experiment.plan.planId,
    status: experiment.status,
    completedAttempts: experiment.attempts.length,
    plannedAttempts:
      experiment.plan.tasks.length * experiment.plan.repetitions * CONFIG_KEYS.length,
    groups,
    comparisons,
    interpretation: 'Outcome direction is not predeclared; inspect intervals, paired transitions, and cost together.',
  }
  await Promise.all([
    writeFile(path.join(directory, 'attempts.csv'), csv),
    writeFile(path.join(directory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`),
    writeFile(path.join(directory, 'summary.md'), markdownSummary(
      experiment.plan.planId,
      experiment.status,
      {
        completed: summary.completedAttempts,
        planned: summary.plannedAttempts,
      },
      groups,
      comparisons,
    )),
  ])
}
