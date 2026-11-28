import type { ModelUsage } from './model.js'

export type Usage = {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  cacheCreation5mInputTokens: number
  cacheCreation1hInputTokens: number
}

export const EMPTY_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation5mInputTokens: 0,
  cacheCreation1hInputTokens: 0,
}

export function emptyUsage(): Usage {
  return { ...EMPTY_USAGE }
}

export function observedInputTokens(
  usage: ModelUsage,
): number {
  return usage.input_tokens +
    usage.cache_read_input_tokens +
    usage.cache_creation_input_tokens
}

export function addModelUsage(
  total: Usage,
  usage: ModelUsage,
): void {
  total.inputTokens += usage.input_tokens
  total.outputTokens += usage.output_tokens
  total.cacheReadInputTokens +=
    usage.cache_read_input_tokens
  total.cacheCreationInputTokens +=
    usage.cache_creation_input_tokens
  total.cacheCreation5mInputTokens +=
    usage.cache_creation.ephemeral_5m_input_tokens
  total.cacheCreation1hInputTokens +=
    usage.cache_creation.ephemeral_1h_input_tokens
}

export function mergeUsage(
  left: Usage,
  right: Usage,
): Usage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadInputTokens:
      left.cacheReadInputTokens + right.cacheReadInputTokens,
    cacheCreationInputTokens:
      left.cacheCreationInputTokens +
      right.cacheCreationInputTokens,
    cacheCreation5mInputTokens:
      left.cacheCreation5mInputTokens +
      right.cacheCreation5mInputTokens,
    cacheCreation1hInputTokens:
      left.cacheCreation1hInputTokens +
      right.cacheCreation1hInputTokens,
  }
}

export function addUsage(total: Usage, addition: Usage): void {
  total.inputTokens += addition.inputTokens
  total.outputTokens += addition.outputTokens
  total.cacheReadInputTokens += addition.cacheReadInputTokens
  total.cacheCreationInputTokens += addition.cacheCreationInputTokens
  total.cacheCreation5mInputTokens += addition.cacheCreation5mInputTokens
  total.cacheCreation1hInputTokens += addition.cacheCreation1hInputTokens
}

const HAIKU_45_USD_PER_MILLION = {
  input: 1,
  output: 5,
  cacheRead: 0.1,
  cacheCreation5m: 1.25,
  cacheCreation1h: 2,
} as const

export function estimateCostUsd(usage: Usage): number {
  const knownCacheCreation =
    usage.cacheCreation5mInputTokens +
    usage.cacheCreation1hInputTokens
  const unclassifiedCacheCreation = Math.max(
    0,
    usage.cacheCreationInputTokens - knownCacheCreation,
  )

  return (
    usage.inputTokens * HAIKU_45_USD_PER_MILLION.input +
    usage.outputTokens * HAIKU_45_USD_PER_MILLION.output +
    usage.cacheReadInputTokens *
      HAIKU_45_USD_PER_MILLION.cacheRead +
    usage.cacheCreation5mInputTokens *
      HAIKU_45_USD_PER_MILLION.cacheCreation5m +
    usage.cacheCreation1hInputTokens *
      HAIKU_45_USD_PER_MILLION.cacheCreation1h +
    // 当前客户端下一章只写 5m cache；旧响应若没有 TTL
    // breakdown，按 5m 计，不把这部分成本悄悄漏掉。
    unclassifiedCacheCreation *
      HAIKU_45_USD_PER_MILLION.cacheCreation5m
  ) / 1_000_000
}
