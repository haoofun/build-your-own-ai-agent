import { readFile } from 'node:fs/promises'
import type { Usage } from '../src/usage.js'
import { sha256 } from './manifest.js'

export type PricingSnapshot = {
  schemaVersion: 1
  effectiveDate: string
  currency: 'USD'
  model: string
  source: string
  usdPerMillionTokens: {
    input: number
    output: number
    cacheRead: number
    cacheCreation5m: number
    cacheCreation1h: number
  }
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export async function loadPricingSnapshot(
  file: string,
  expectedModel: string,
): Promise<{
  snapshot: PricingSnapshot
  raw: string
  sha256: string
}> {
  const raw = await readFile(file, 'utf8')
  const value = JSON.parse(raw) as Partial<PricingSnapshot>
  const rates = value.usdPerMillionTokens
  if (
    value.schemaVersion !== 1 ||
    value.currency !== 'USD' ||
    value.model !== expectedModel ||
    typeof value.effectiveDate !== 'string' ||
    typeof value.source !== 'string' ||
    rates === undefined ||
    !positive(rates.input) ||
    !positive(rates.output) ||
    !positive(rates.cacheRead) ||
    !positive(rates.cacheCreation5m) ||
    !positive(rates.cacheCreation1h)
  ) {
    throw new Error('Invalid or mismatched pricing snapshot')
  }
  return {
    snapshot: value as PricingSnapshot,
    raw,
    sha256: sha256(raw),
  }
}

export function estimateEvalCostUsd(
  usage: Usage,
  snapshot: PricingSnapshot,
): number {
  const rates = snapshot.usdPerMillionTokens
  const knownCreation =
    usage.cacheCreation5mInputTokens +
    usage.cacheCreation1hInputTokens
  const unclassifiedCreation = Math.max(
    0,
    usage.cacheCreationInputTokens - knownCreation,
  )
  return (
    usage.inputTokens * rates.input +
    usage.outputTokens * rates.output +
    usage.cacheReadInputTokens * rates.cacheRead +
    usage.cacheCreation5mInputTokens * rates.cacheCreation5m +
    usage.cacheCreation1hInputTokens * rates.cacheCreation1h +
    unclassifiedCreation * rates.cacheCreation5m
  ) / 1_000_000
}
