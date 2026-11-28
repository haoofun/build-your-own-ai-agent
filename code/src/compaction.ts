import type Anthropic from '@anthropic-ai/sdk'
import type { CallModel, SystemPrompt } from './model.js'
import { addModelUsage, emptyUsage, type Usage } from './usage.js'

export type CompactionConfig = {
  contextWindow: number
  reserveTokens: number
  keepRecentTokens: number
  summaryMaxTokens?: number
}

export type CompactionFact = {
  tool: string
  input: string
  result: string
  isError: boolean
}

export type CompactionDetails = {
  settledToolCalls: CompactionFact[]
}

type CompactMessagesOptions = {
  messages: Anthropic.MessageParam[]
  rootTask: string
  rootTaskIndex: number
  callModel: CallModel
  signal: AbortSignal
  system: SystemPrompt
  keepRecentTokens: number
  summaryMaxTokens?: number
  pinned: Anthropic.MessageParam[]
  onUsageDelta(usage: Usage): void
}

export type CompactMessagesResult = {
  messages: Anthropic.MessageParam[]
  rootTaskIndex: number
  cutIndex: number
  details: CompactionDetails
}

export const SUMMARY_INSTRUCTION = `Summarize the preceding coding-agent history for continuation.
Preserve decisions, unresolved errors, file paths, symbols and next steps.
Do not invent tool results. Do not repeat the current user task.
Return only a concise summary as plain text.`

const MEMORY_PREFIX = 'BYOAA_COMPACTION\n'
const MAX_FACTS = 24
const MAX_FACT_CHARS = 800

export function readRootTask(message: Anthropic.MessageParam | undefined): string | undefined {
  return message?.role === 'user' &&
    typeof message.content === 'string'
    ? message.content
    : undefined
}

function blocks(content: Anthropic.MessageParam['content']): Anthropic.ContentBlockParam[] {
  return typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : content
}

function toolUseIds(message: Anthropic.MessageParam): string[] {
  if (message.role !== 'assistant') return []
  return blocks(message.content).flatMap((block) =>
    block.type === 'tool_use' ? [block.id] : [],
  )
}

function toolResultIds(message: Anthropic.MessageParam): string[] {
  if (message.role !== 'user') return []
  return blocks(message.content).flatMap((block) =>
    block.type === 'tool_result' ? [block.tool_use_id] : [],
  )
}

// Shared with Session: only complete tool batches may enter persisted history.
export function toolPairError(messages: Anthropic.MessageParam[]): string | undefined {
  let pending: Set<string> | undefined
  for (const message of messages) {
    const results = toolResultIds(message)
    if (pending) {
      const expected = pending
      if (
        message.role !== 'user' ||
        results.length !== expected.size ||
        new Set(results).size !== expected.size ||
        results.some((id) => !expected.has(id))
      ) {
        return 'Unpaired tool_use/tool_result messages'
      }
      pending = undefined
    } else if (results.length > 0) {
      return 'Orphan tool_result message'
    }

    const uses = toolUseIds(message)
    if (uses.length > 0) {
      if (new Set(uses).size !== uses.length) {
        return 'Duplicate tool_use id'
      }
      pending = new Set(uses)
    }
  }
  return pending ? 'Unpaired tool_use/tool_result messages' : undefined
}

// All calls in a settled assistant turn must be answered by the next user
// message. We never open or edit an assistant content-block array.
export function assertValidMessages(
  messages: Anthropic.MessageParam[],
): void {
  const error = toolPairError(messages)
  if (error) throw new Error(error)
}

export function isLegalCompactionCut(messages: Anthropic.MessageParam[], index: number): boolean {
  return Number.isInteger(index) &&
    index >= 0 &&
    index <= messages.length &&
    (index === messages.length || toolResultIds(messages[index]!).length === 0)
}

// This selects a suffix only. The full request watermark uses count_tokens.
export function estimateMessageTokens(message: Anthropic.MessageParam): number {
  return Math.max(1, Math.ceil(JSON.stringify(message).length / 4))
}

export function findRecentCutIndex(messages: Anthropic.MessageParam[], keepRecentTokens: number): number {
  if (!Number.isFinite(keepRecentTokens) || keepRecentTokens < 0) {
    throw new Error('keepRecentTokens must be non-negative')
  }
  let tokens = 0
  let cut = messages.length
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    tokens += estimateMessageTokens(messages[index]!)
    if (tokens > keepRecentTokens) break
    if (isLegalCompactionCut(messages, index)) cut = index
  }
  return cut
}

function excerpt(value: string): string {
  return value.length <= MAX_FACT_CHARS
    ? value
    : `${value.slice(0, MAX_FACT_CHARS)}…`
}

function isFact(value: unknown): value is CompactionFact {
  if (value === null || typeof value !== 'object') return false
  const fact = value as Record<string, unknown>
  return typeof fact.tool === 'string' &&
    typeof fact.input === 'string' &&
    typeof fact.result === 'string' &&
    typeof fact.isError === 'boolean'
}

function priorFacts(messages: Anthropic.MessageParam[]): CompactionFact[] {
  const facts: CompactionFact[] = []
  for (let index = 1; index < messages.length; index += 1) {
    const prior = messages[index - 1]
    const message = messages[index]
    if (prior?.role !== 'user' ||
      prior.content !== 'Restore this compacted session context before continuing.' ||
      message?.role !== 'assistant') continue
    for (const block of blocks(message.content)) {
      if (block.type !== 'text' || !block.text.startsWith(MEMORY_PREFIX)) continue
      try {
        const parsed: unknown = JSON.parse(block.text.slice(MEMORY_PREFIX.length))
        if (parsed !== null && typeof parsed === 'object' &&
          'details' in parsed && parsed.details !== null &&
          typeof parsed.details === 'object' &&
          'settledToolCalls' in parsed.details &&
          Array.isArray(parsed.details.settledToolCalls)) {
          facts.push(...parsed.details.settledToolCalls.filter(isFact)
            .filter((fact) => fact.tool !== 'task'))
        }
      } catch {
        // Ordinary assistant text is never accepted as a prior memory record.
      }
    }
  }
  return facts
}

export function buildCompactionDetails(
  messages: Anthropic.MessageParam[],
): CompactionDetails {
  assertValidMessages(messages)
  const facts = priorFacts(messages)
  let pending = new Map<string, Anthropic.ToolUseBlockParam>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      pending = new Map(blocks(message.content)
        .filter((block): block is Anthropic.ToolUseBlockParam =>
          block.type === 'tool_use')
        .map((use) => [use.id, use]))
      continue
    }
    for (const block of blocks(message.content)) {
      if (block.type !== 'tool_result') continue
      const use = pending.get(block.tool_use_id)
      if (!use) continue
      if (use.name === 'task') {
        pending.delete(block.tool_use_id)
        continue
      }
      facts.push({
        tool: use.name,
        input: excerpt(JSON.stringify(use.input)),
        result: excerpt(typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content)),
        isError: block.is_error === true,
      })
      pending.delete(block.tool_use_id)
    }
  }
  return { settledToolCalls: facts.slice(-MAX_FACTS) }
}

function summaryText(content: Anthropic.ContentBlockParam[]): string {
  return content
    .filter((block): block is Anthropic.TextBlockParam => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim()
}

export async function compactMessages(opts: CompactMessagesOptions): Promise<CompactMessagesResult> {
  opts.signal.throwIfAborted()
  assertValidMessages(opts.messages)
  if (!opts.rootTask || readRootTask(opts.messages[opts.rootTaskIndex]) !== opts.rootTask) {
    throw new Error('rootTaskIndex does not identify the current root task')
  }

  const previous = opts.messages.slice(0, opts.rootTaskIndex)
  const progress = opts.messages.slice(opts.rootTaskIndex + 1)
  const cutIndex = findRecentCutIndex(progress, opts.keepRecentTokens)
  const discarded = [...previous, ...progress.slice(0, cutIndex)]
  const recent = progress.slice(cutIndex)
  if (discarded.length === 0) {
    throw new Error('No history is available to compact')
  }
  assertValidMessages(discarded)
  assertValidMessages(recent)
  const details = buildCompactionDetails(discarded)

  // The root task is omitted from this sampling request so its wording is
  // never delegated to a lossy summary. The summary cannot invoke tools.
  const response = await opts.callModel({
    messages: [
      { role: 'user', content: 'Summarize the following settled history. The current task is deliberately omitted.' },
      ...discarded,
      { role: 'user', content: SUMMARY_INSTRUCTION },
    ],
    tools: [],
    system: opts.system,
    signal: opts.signal,
    maxTokens: opts.summaryMaxTokens ?? 2_048,
    onTextDelta: () => { },
  })
  const usage = emptyUsage()
  addModelUsage(usage, response.usage)
  opts.onUsageDelta(usage)
  opts.signal.throwIfAborted()

  if (response.stop_reason !== 'end_turn') {
    throw new Error(`Compaction summary was incomplete: ${response.stop_reason}`)
  }
  const summary = summaryText(response.content)
  if (!summary) throw new Error('Compaction summary was empty')
  if (summary.includes(opts.rootTask)) {
    throw new Error('Compaction summary repeated the root task verbatim')
  }

  const memory: Anthropic.MessageParam = {
    role: 'assistant',
    content: [{
      type: 'text',
      text: MEMORY_PREFIX + JSON.stringify({ summary, details }),
    }],
  }
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: 'Restore this compacted session context before continuing.' },
    memory,
    ...opts.pinned,
    { role: 'user', content: opts.rootTask },
    ...recent,
  ]
  assertValidMessages(messages)

  return {
    messages,
    rootTaskIndex: 2 + opts.pinned.length,
    cutIndex,
    details,
  }
}

export function compactionTrigger(config: CompactionConfig): number {
  const { contextWindow, reserveTokens, keepRecentTokens, summaryMaxTokens } = config
  if (!Number.isFinite(contextWindow) || !Number.isFinite(reserveTokens) ||
    !Number.isFinite(keepRecentTokens) || contextWindow <= 0 ||
    reserveTokens <= 0 || keepRecentTokens < 0 ||
    (summaryMaxTokens !== undefined &&
      (!Number.isInteger(summaryMaxTokens) || summaryMaxTokens <= 0))) {
    throw new Error('Invalid compaction configuration')
  }
  const trigger = contextWindow - reserveTokens
  if (trigger <= 0 || keepRecentTokens >= trigger) {
    throw new Error('Compaction config must leave a gap below the trigger')
  }
  return trigger
}

export function assertCompactionReducedInput(
  before: number,
  after: number,
  trigger: number,
): void {
  if (after >= before) {
    throw new Error(`Compaction did not reduce input: ${before} -> ${after}`)
  }
  if (after >= trigger) {
    throw new Error(`Compaction remained above trigger: ${after} >= ${trigger}`)
  }
}
