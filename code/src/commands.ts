import type Anthropic from '@anthropic-ai/sdk'
import { assertCompactionReducedInput, compactMessages, compactionTrigger, readRootTask, type CompactionConfig } from './compaction.js'
import type { CallModel, CountInputTokens, SystemPrompt } from './model.js'
import type { ExecutionEnv } from './env.js'
import { loadSkill, skillMessages } from './skills.js'
import type { SessionState } from './session.js'
import { mergeUsage, emptyUsage } from './usage.js'

export async function skillSession(current: SessionState, file: string, env: ExecutionEnv, signal: AbortSignal): Promise<SessionState> {
  const result = await loadSkill(current.skills, file, env, signal)
  if (!result.loaded) return current
  return {
    ...current,
    skills: result.skills,
    messages: [...current.messages, ...skillMessages([result.skills.at(-1)!])],
  }
}

// The caller must persist the returned state even on summary failure: settled
// summary usage is real. Old messages remain intact until all checks succeed.
export async function compactSession(options: {
  current: SessionState
  config: CompactionConfig
  callModel: CallModel
  countInputTokens: CountInputTokens
  system: SystemPrompt
  tools: Anthropic.Tool[]
  signal: AbortSignal
  pinned: Anthropic.MessageParam[]
}): Promise<{ next: SessionState; error?: unknown }> {
  const { current, signal, system, tools } = options
  let usageDelta = emptyUsage()
  try {
    let rootTaskIndex = current.messages.length - 1
    while (rootTaskIndex >= 0 && readRootTask(current.messages[rootTaskIndex]) === undefined) rootTaskIndex -= 1
    const rootTask = readRootTask(current.messages[rootTaskIndex])
    if (!rootTask) throw new Error('No user task is available to compact')
    const before = await options.countInputTokens({ messages: current.messages, tools, system, signal })
    const compacted = await compactMessages({
      messages: current.messages, rootTask, rootTaskIndex,
      callModel: options.callModel, signal, system,
      keepRecentTokens: options.config.keepRecentTokens,
      summaryMaxTokens: options.config.summaryMaxTokens,
      pinned: options.pinned,
      onUsageDelta(delta) { usageDelta = mergeUsage(usageDelta, delta) },
    })
    const after = await options.countInputTokens({ messages: compacted.messages, tools, system, signal })
    assertCompactionReducedInput(before, after, compactionTrigger(options.config))
    return { next: { ...current, messages: compacted.messages, usageTotals: mergeUsage(current.usageTotals, usageDelta) } }
  } catch (error) {
    return { next: { ...current, usageTotals: mergeUsage(current.usageTotals, usageDelta) }, error }
  }
}
