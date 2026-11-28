import Anthropic from '@anthropic-ai/sdk'
import type { ExecutionEnv } from './env.js'
import type {
  CallModel,
  CountInputTokens,
  ModelRetry,
  SystemPrompt,
} from './model.js'
import type {
  ApprovalRequest,
  Tool,
  ToolResult,
  ToolVisibleResult,
} from './tools.js'
import type { AgentError } from './errors.js'
import {
  assertCompactionReducedInput,
  compactMessages,
  compactionTrigger,
  readRootTask,
  type CompactionConfig,
} from './compaction.js'
import {
  addModelUsage,
  addUsage,
  emptyUsage,
  observedInputTokens,
  type Usage,
} from './usage.js'

export type ContextWatermark = {
  nextEstimatedInputTokens: number
  lastObservedInputTokens?: number
}

export type RunOutcome =
  | { reason: 'done' }
  | { reason: 'max_turns' }
  | { reason: 'no_progress' }
  | { reason: 'aborted' }
  | { reason: 'failed'; error: AgentError }

export type RunResult = {
  messages: Anthropic.MessageParam[]
  usageDelta: Usage
  context: ContextWatermark
} & RunOutcome

export type CoreAgentEvent =
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_start'
      id: string
      name: string
      input: unknown
    }
  | {
      type: 'tool_end'
      id: string
      name: string
      result: ToolResult
    }
  | ({ type: 'model_retry' } & ModelRetry)
  | ({ type: 'context_usage' } & ContextWatermark)
  | { type: 'compaction_start'; beforeTokens: number }
  | {
      type: 'compaction_end'
      beforeTokens: number
      afterTokens: number
      cutIndex: number
    }
  | {
      type: 'run_end'
      usageDelta: Usage
      context: ContextWatermark
    } & RunOutcome

export type AgentEvent = CoreAgentEvent | {
  type: 'task_event'
  taskId: string
  event: CoreAgentEvent
}

export type ToolCallContext = Readonly<{
  id: string
  name: string
  input: unknown
  approval?: ApprovalRequest
}>

export type BeforeToolCallResult =
  | { action: 'continue' }
  | { action: 'block'; reason: string }

export type BeforeToolCall = (
  context: ToolCallContext,
  signal: AbortSignal,
) => Promise<BeforeToolCallResult>

export type AfterToolCall = (
  context: ToolCallContext,
  result: Readonly<ToolResult>,
  signal: AbortSignal,
) => Promise<ToolVisibleResult>

type BaseRunAgentOptions = {
  messages: Anthropic.MessageParam[]
  system: SystemPrompt
  callModel: CallModel
  countInputTokens: CountInputTokens
  tools: Tool[]
  env: ExecutionEnv
  signal: AbortSignal
  maxTurns?: number
  onEvent?(event: AgentEvent): void
  beforeToolCall?: BeforeToolCall
  afterToolCall: AfterToolCall
}

type RunAgentOptions = BaseRunAgentOptions & (
  | { compaction?: undefined; rootTask?: never; readPinned?: never }
  | {
      compaction: CompactionConfig
      rootTask: string
      readPinned(signal: AbortSignal): Promise<Anthropic.MessageParam[]>
    }
)

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}

function errorResult(
  code: string,
  message: string,
): ToolResult {
  return {
    content: message,
    isError: true,
    error: { code, message },
  }
}

function stableInput(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableInput).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableInput(entry)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function repeatedFailureKey(toolUse: Anthropic.ToolUseBlockParam): string {
  return `${toolUse.name}\n${stableInput(toolUse.input)}`
}

function countsAsFailure(result: ToolResult): result is ToolResult & { isError: true } {
  return result.isError && ![
    'UNKNOWN_TOOL', 'APPROVAL_UNAVAILABLE', 'TOOL_BLOCKED', 'TOOL_ABORTED',
    'TOOL_PIPELINE_FAILED', 'REPEATED_TOOL_FAILURE', 'TOOL_SKIPPED_NO_PROGRESS',
  ].includes(result.error.code)
}

async function executeToolCall(
  toolUse: Anthropic.ToolUseBlockParam,
  opts: RunAgentOptions,
): Promise<ToolResult> {
  if (opts.signal.aborted) {
    return errorResult(
      'TOOL_ABORTED',
      'Tool call skipped because the run was cancelled.',
    )
  }

  try {
    const tool = opts.tools.find(
      (candidate) =>
        candidate.definition.name === toolUse.name,
    )
    if (!tool) {
      return errorResult(
        'UNKNOWN_TOOL',
        `Unknown tool: ${toolUse.name}`,
      )
    }

    const prepared = tool.prepare(toolUse.input)
    const context: ToolCallContext = Object.freeze({
      id: toolUse.id,
      name: toolUse.name,
      input: structuredClone(toolUse.input),
      ...(prepared.approval
        ? {
            approval: Object.freeze({
              ...prepared.approval,
            }),
          }
        : {}),
    })

    if (!opts.beforeToolCall) {
      if (prepared.approval) {
        return errorResult(
          'APPROVAL_UNAVAILABLE',
          `Permission denied: no beforeToolCall hook is available for ${toolUse.name}.`,
        )
      }
    } else {
      const decision = await opts.beforeToolCall(
        context,
        opts.signal,
      )
      if (decision.action === 'block') {
        return errorResult('TOOL_BLOCKED', decision.reason)
      }
    }

    opts.signal.throwIfAborted()
    let result: ToolResult
    try {
      result = await prepared.execute(opts.env, opts.signal, {
        id: toolUse.id,
        emitChildEvent: (event) => opts.onEvent?.({
          type: 'task_event', taskId: toolUse.id, event,
        }),
      })
    } catch (error) {
      if (opts.signal.aborted) {
        return errorResult(
          'TOOL_ABORTED',
          'Tool execution was cancelled.',
        )
      }
      result = errorResult('TOOL_EXECUTION_FAILED', errorMessage(error))
    }

    const nestedUsage = result.usageDelta ? { ...result.usageDelta } : undefined
    if (opts.signal.aborted) {
      return { ...errorResult('TOOL_ABORTED', 'Tool result processing was cancelled.'),
        ...(nestedUsage ? { usageDelta: nestedUsage } : {}) }
    }
    try {
      const visible = await opts.afterToolCall(context, result, opts.signal)
      const { usageDelta: _ignored, ...visibleResult } = visible as ToolVisibleResult & { usageDelta?: Usage }
      return { ...visibleResult, ...(nestedUsage ? { usageDelta: nestedUsage } : {}) }
    } catch (error) {
      return {
        ...errorResult(opts.signal.aborted ? 'TOOL_ABORTED' : 'TOOL_PIPELINE_FAILED',
          opts.signal.aborted ? 'Tool result processing was cancelled.' : errorMessage(error)),
        ...(nestedUsage ? { usageDelta: nestedUsage } : {}),
      }
    }
  } catch (error) {
    if (opts.signal.aborted) {
      return errorResult(
        'TOOL_ABORTED',
        'Tool result processing was cancelled.',
      )
    }
    return errorResult('TOOL_PIPELINE_FAILED', errorMessage(error))
  }
}

export async function runAgent(
  opts: RunAgentOptions,
): Promise<RunResult> {
  let messages = [...opts.messages]
  const usageDelta = emptyUsage()
  const definitions = opts.tools.map(
    (tool) => tool.definition,
  )
  const maxTurns = opts.maxTurns ?? 12
  let context: ContextWatermark = {
    nextEstimatedInputTokens: 0,
  }
  let rootTaskIndex = messages.length - 1
  let phase: 'run' | 'compaction' = 'run'
  let repeated: { call: string; error: string; rounds: number; warned: boolean } | undefined

  const finish = (outcome: RunOutcome): RunResult => {
    const result: RunResult = {
      messages,
      usageDelta,
      context,
      ...outcome,
    }
    opts.onEvent?.({
      type: 'run_end',
      usageDelta: { ...usageDelta },
      context: { ...context },
      ...outcome,
    })
    return result
  }

  try {
    if (opts.compaction &&
      (!opts.rootTask || readRootTask(messages[rootTaskIndex]) !== opts.rootTask)) {
      return finish({
        reason: 'failed',
        error: {
          code: 'INVALID_ROOT_TASK',
          message: 'rootTask must be the current run input message',
        },
      })
    }

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      opts.signal.throwIfAborted()

      let nextEstimatedInputTokens =
        await opts.countInputTokens({
          messages,
          tools: definitions,
          system: opts.system,
          signal: opts.signal,
        })
      context = { ...context, nextEstimatedInputTokens }

      if (opts.compaction && opts.rootTask) {
        phase = 'compaction'
        const trigger = compactionTrigger(opts.compaction)
        if (nextEstimatedInputTokens >= trigger) {
          const beforeTokens = nextEstimatedInputTokens
          opts.onEvent?.({ type: 'compaction_start', beforeTokens })
          const pinned = await opts.readPinned(opts.signal)
          const compacted = await compactMessages({
            messages,
            rootTask: opts.rootTask,
            rootTaskIndex,
            callModel: opts.callModel,
            signal: opts.signal,
            system: opts.system,
            keepRecentTokens: opts.compaction.keepRecentTokens,
            summaryMaxTokens: opts.compaction.summaryMaxTokens,
            pinned,
            onUsageDelta: (usage) => addUsage(usageDelta, usage),
          })
          const afterTokens = await opts.countInputTokens({
            messages: compacted.messages,
            tools: definitions,
            system: opts.system,
            signal: opts.signal,
          })
          assertCompactionReducedInput(beforeTokens, afterTokens, trigger)
          messages = compacted.messages
          rootTaskIndex = compacted.rootTaskIndex
          nextEstimatedInputTokens = afterTokens
          context = { ...context, nextEstimatedInputTokens: afterTokens }
          opts.onEvent?.({
            type: 'compaction_end',
            beforeTokens,
            afterTokens,
            cutIndex: compacted.cutIndex,
          })
        }
        phase = 'run'
      }

      opts.onEvent?.({
        type: 'context_usage',
        ...context,
      })

      const message = await opts.callModel({
        messages,
        tools: definitions,
        system: opts.system,
        signal: opts.signal,
        onTextDelta: (text) => {
          opts.onEvent?.({ type: 'text_delta', text })
        },
        onRetry: (retry) => {
          opts.onEvent?.({
            type: 'model_retry',
            ...retry,
          })
        },
      })

      addModelUsage(usageDelta, message.usage)
      context = {
        nextEstimatedInputTokens,
        lastObservedInputTokens:
          observedInputTokens(message.usage),
      }

      if (message.stop_reason === 'end_turn') {
        messages.push({
          role: 'assistant',
          content: message.content,
        })
        return finish({ reason: 'done' })
      }

      if (message.stop_reason !== 'tool_use') {
        return finish({
          reason: 'failed',
          error: {
            code: 'UNEXPECTED_STOP_REASON',
            message: `Unexpected stop reason: ${message.stop_reason}`,
          },
        })
      }

      const toolUses = message.content.filter(
        (block): block is Anthropic.ToolUseBlockParam =>
          block.type === 'tool_use',
      )
      if (toolUses.length === 0) {
        return finish({
          reason: 'failed',
          error: {
            code: 'MISSING_TOOL_USE',
            message: 'stop_reason is tool_use but no tool_use block was found',
          },
        })
      }

      const toolResults: Anthropic.ToolResultBlockParam[] = []
      let roundFailure: { call: string; error: string } | undefined
      let roundHasProgress = false
      let stopForNoProgress = false
      let warnedThisRound = false
      for (const toolUse of toolUses) {
        opts.onEvent?.({
          type: 'tool_start',
          id: toolUse.id,
          name: toolUse.name,
          input: toolUse.input,
        })
        const call = repeatedFailureKey(toolUse)
        if (repeated && repeated.call !== call) repeated = undefined
        let result: ToolResult
        if (stopForNoProgress) {
          result = errorResult('TOOL_SKIPPED_NO_PROGRESS', 'Tool call skipped after no_progress was detected.')
        } else if (repeated && repeated.rounds >= 2 && repeated.call === call) {
          if (repeated.warned) {
            stopForNoProgress = true
            result = errorResult('TOOL_SKIPPED_NO_PROGRESS', 'Repeated failed call skipped; run is stopping with no_progress.')
          } else {
            warnedThisRound = true
            result = errorResult('REPEATED_TOOL_FAILURE', 'This exact call failed in two consecutive model responses. It was not executed again. Change the call or explain the failure.')
          }
        } else {
          result = await executeToolCall(toolUse, opts)
          if (result.usageDelta) addUsage(usageDelta, result.usageDelta)
          if (countsAsFailure(result)) {
            roundFailure ??= {
              call,
              error: `${result.error.code}\n${result.error.message}`,
            }
          } else {
            roundHasProgress = true
          }
        }
        opts.onEvent?.({
          type: 'tool_end',
          id: toolUse.id,
          name: toolUse.name,
          result,
        })
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          content: result.content,
          ...(result.isError ? { is_error: true } : {}),
        })
      }

      messages.push(
        {
          role: 'assistant',
          content: message.content,
        },
        {
          role: 'user',
          content: toolResults,
        },
      )

      if (opts.signal.aborted) {
        return finish({ reason: 'aborted' })
      }
      if (stopForNoProgress) return finish({ reason: 'no_progress' })

      if (roundHasProgress) {
        repeated = undefined
      } else if (warnedThisRound && repeated) {
        repeated.warned = true
      } else if (roundFailure) {
        if (repeated && repeated.call === roundFailure.call &&
          repeated.error === roundFailure.error) {
          repeated.rounds += 1
        } else {
          repeated = { ...roundFailure, rounds: 1, warned: false }
        }
      } else {
        repeated = undefined
      }
    }

    return finish({ reason: 'max_turns' })
  } catch (error) {
    if (opts.signal.aborted) {
      return finish({ reason: 'aborted' })
    }
    return finish({
      reason: 'failed',
      error: {
        code: phase === 'compaction' ? 'COMPACTION_FAILED' : 'RUN_FAILED',
        message: errorMessage(error),
      },
    })
  }
}
