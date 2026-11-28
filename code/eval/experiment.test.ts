import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertIncrementalAblation,
  buildSchedule,
  parseFrozenPlan,
  type FrozenExperimentPlan,
} from './experiment.js'
import { wilson95 } from './report.js'
import type { EvalConfig } from './types.js'

function configs(): Record<'A' | 'B' | 'C', EvalConfig> {
  const base = {
    schemaVersion: 1 as const,
    model: 'fixed-model',
    temperature: 0,
    maxTurns: 12,
    maxTokensPerRequest: 1024,
    timeoutMs: 60_000,
    maxSettledTokens: 100_000,
    maxUsd: 1,
    approvalPolicy: 'allow_all_recorded' as const,
    pricingSnapshot: 'pricing.json',
  }
  return {
    A: { ...base, name: 'A', features: { compaction: false, todo: false } },
    B: { ...base, name: 'B', features: { compaction: true, todo: false } },
    C: { ...base, name: 'C', features: { compaction: true, todo: true } },
  }
}

const plan: FrozenExperimentPlan = {
  schemaVersion: 1,
  planId: 'test',
  createdAt: '2026-08-25T00:00:00.000Z',
  repetitions: 3,
  seed: 42,
  maxExperimentUsd: 9,
  worstCaseUsd: 9,
  repository: {
    gitSha: 'a'.repeat(40),
    pricingSnapshotPath: 'pricing.json',
    pricingSnapshotSha256: 'a'.repeat(64),
  },
  tasks: [
    {
      id: 'long', taskVersion: '1', stratum: 'long-context',
      manifestPath: 'long.json',
      manifestSha256: 'a'.repeat(64), fixtureSha256: 'b'.repeat(64),
    },
  ],
  configs: [
    { key: 'A', path: 'A.json', sha256: 'a'.repeat(64) },
    { key: 'B', path: 'B.json', sha256: 'b'.repeat(64) },
    { key: 'C', path: 'C.json', sha256: 'c'.repeat(64) },
  ],
  comparisons: [{ left: 'A', right: 'B' }, { left: 'B', right: 'C' }],
  metrics: [
    'pass_rate_wilson_95',
    'settled_tokens_median_iqr',
    'usd_median_iqr',
    'paired_win_loss_tie',
  ],
}

test('A B C differ only by incremental features', () => {
  assert.doesNotThrow(() => assertIncrementalAblation(configs()))
  const changed = configs()
  changed.C.maxTurns = 99
  assert.throws(() => assertIncrementalAblation(changed))
})

test('schedule is seeded, paired, and complete', () => {
  const first = buildSchedule(plan)
  const second = buildSchedule(plan)
  assert.deepEqual(first, second)
  assert.equal(first.length, 9)
  for (const repetition of [1, 2, 3]) {
    const block = first.filter((item) => item.repetition === repetition)
    assert.deepEqual(
      block.map((item) => item.configKey).sort(),
      ['A', 'B', 'C'],
    )
  }
})

test('Wilson interval remains bounded and does not collapse at small n', () => {
  const interval = wilson95(8, 10)
  assert.ok(interval)
  const [low, high] = interval
  assert.ok(low > 0 && low < 0.8)
  assert.ok(high > 0.8 && high < 1)
  assert.equal(wilson95(0, 0), null)
})

test('plan parser rejects duplicate task ids and escaping paths', () => {
  assert.doesNotThrow(() => parseFrozenPlan(plan, process.cwd()))
  assert.throws(() => parseFrozenPlan({
    ...plan,
    tasks: [plan.tasks[0], { ...plan.tasks[0], manifestPath: '../outside.json' }],
  }, process.cwd()))
})
