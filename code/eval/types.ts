import type Anthropic from '@anthropic-ai/sdk'
import type { AgentEvent, CoreAgentEvent, RunOutcome } from '../src/agent.js'
import type { ApprovalRecord } from '../src/terminal-approval.js'
import type { Usage } from '../src/usage.js'

export type TaskStratum =
  | 'long-context'
  | 'multi-step'
  | 'general'

export type OracleSpec =
  | {
      type: 'exit_code'
      command: string
      args: string[]
      expected: number
    }
  | {
      type: 'file_state'
      path: string
      equals?: string
      contains?: string
      sha256?: string
    }
  | {
      type: 'transcript'
      assertion:
        | 'tool_called'
        | 'assistant_contains'
        | 'tool_result_contains'
      name?: string
      contains?: string
    }

export type TaskManifest = {
  schemaVersion: 1
  id: string
  taskVersion: string
  stratum: TaskStratum
  fixture: string
  prompt: string
  oracles: OracleSpec[]
}

export type EvalFeatures = {
  compaction: boolean
  todo: boolean
}

export type EvalConfig = {
  schemaVersion: 1
  name: string
  model: string
  maxTurns: number
  maxTokensPerRequest: number
  temperature: number
  timeoutMs: number
  maxSettledTokens: number
  maxUsd: number
  approvalPolicy: 'allow_all_recorded' | 'deny_all'
  features: EvalFeatures
  compaction?: import('../src/compaction.js').CompactionConfig
  pricingSnapshot: string
}

export type RecordedEvent = ReturnType<typeof recordAgentEvent>

export type StructuredTranscript = {
  prompt: string
  messages: Anthropic.MessageParam[]
  events: RecordedEvent[]
  approvals: ApprovalRecord[]
}

export type OracleResult = {
  spec: OracleSpec
  passed: boolean
  actual: string
}

export type AttemptStatus =
  | 'pass'
  | 'fail'
  | 'timeout'
  | 'budget_exceeded'
  | 'infra_error'
  | 'invalid_task'
  | 'aborted'

export type AttemptRecord = {
  schemaVersion: 1
  attemptId: string
  taskId: string
  taskVersion: string
  taskManifestSha256: string
  fixtureSha256: string
  configName: string
  configSha256: string
  status: AttemptStatus
  runReason?: RunOutcome['reason']
  usageDelta: Usage
  estimatedCostUsd: number
  startedAt: string
  finishedAt: string
  metadata: {
    gitSha: string
    model: string
    temperature: number
    anthropicSdkVersion: string
    node: string
    os: string
    arch: string
    pricingSnapshot: string
    pricingSnapshotSha256: string
  }
  oracleResults: OracleResult[]
  error?: string
}

function recordCoreEvent(event: CoreAgentEvent) {
  switch (event.type) {
    case 'text_delta':
      return { type: event.type, text: event.text }
    case 'tool_start':
      return {
        type: event.type,
        id: event.id,
        name: event.name,
        input: event.input,
      }
    case 'tool_end':
      return {
        type: event.type,
        id: event.id,
        name: event.name,
        content: event.result.content,
        isError: event.result.isError === true,
      }
    case 'model_retry':
      return {
        type: event.type,
        attempt: event.attempt,
        delayMs: event.delayMs,
      }
    case 'context_usage':
      return {
        type: event.type,
        nextEstimatedInputTokens: event.nextEstimatedInputTokens,
        lastObservedInputTokens: event.lastObservedInputTokens,
      }
    case 'compaction_start':
      return { type: event.type, beforeTokens: event.beforeTokens }
    case 'compaction_end':
      return {
        type: event.type,
        beforeTokens: event.beforeTokens,
        afterTokens: event.afterTokens,
        cutIndex: event.cutIndex,
      }
    case 'run_end':
      return {
        type: event.type,
        reason: event.reason,
        usageDelta: event.usageDelta,
        context: event.context,
        ...(event.reason === 'failed' ? { error: event.error } : {}),
      }
  }
}

export function recordAgentEvent(event: AgentEvent) {
  return event.type === 'task_event'
    ? { type: 'task_event' as const, taskId: event.taskId, event: recordCoreEvent(event.event) }
    : recordCoreEvent(event)
}
