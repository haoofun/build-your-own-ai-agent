import type Anthropic from '@anthropic-ai/sdk'
import { runAgent, type RunOutcome } from './agent.js'
import { truncateToolCallResult, truncateToolResult } from './context.js'
import type { ExecutionEnv } from './env.js'
import type { CallModel, CountInputTokens, SystemPrompt } from './model.js'
import { tools, type Tool, type ToolResult } from './tools.js'
import type { AgentError } from './errors.js'
import type { Usage } from './usage.js'

const EXPLORER_TOOLS = tools.filter((tool) =>
  tool.definition.name === 'read_file' || tool.definition.name === 'grep',
)
const MAX_EXPLORERS_PER_RUN = 2
const MAX_REPORT_CHARS = 12_000

const EXPLORER_SYSTEM: SystemPrompt = [{
  type: 'text',
  text: `You are a read-only repository explorer. Investigate the assigned question with read_file and grep.
For every conclusion, cite the source using exact file:line syntax (for example src/foo.ts:12).
Do not list the file path and line number separately. If the handoff lacks
necessary context, say what is missing rather than guessing. You cannot change files, run commands,
update Todo, or delegate. Your report is unverified until the parent checks it.`,
}]

export type TaskEvidence = { kind: 'file_line'; path: string; line: number }

export type TaskDetails =
  | { status: 'accepted'; reason: 'done'; report: string; evidence: [TaskEvidence, ...TaskEvidence[]]; unverified: true }
  | { status: 'rejected'; reason: RunOutcome['reason']; error: AgentError; unverified: true }

type Handoff = {
  objective: string
  scope: string
  known_facts: string
  evidence_required: string
  non_goals: string
}

function parseHandoff(input: unknown): Handoff {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('task input must be an object')
  }
  const record = input as Record<string, unknown>
  const fields = ['objective', 'scope', 'known_facts', 'evidence_required', 'non_goals'] as const
  const handoff = {} as Handoff
  for (const field of fields) {
    const value = record[field]
    if (typeof value !== 'string' || value.trim() === '' || value.length > 4_000) {
      throw new Error(`${field} must be a nonempty string of at most 4000 characters`)
    }
    handoff[field] = value
  }
  return handoff
}

function finalText(messages: Anthropic.MessageParam[]): string {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant' || typeof last.content === 'string') return ''
  return last.content.filter((block): block is Anthropic.TextBlockParam =>
    block.type === 'text',
  ).map((block) => block.text).join('\n').trim()
}

function taskError(code: string, message: string, reason: RunOutcome['reason'], usageDelta?: Usage): ToolResult {
  const error = { code, message }
  const details: TaskDetails = { status: 'rejected', reason, error, unverified: true }
  return { isError: true, error, content: message, details, ...(usageDelta ? { usageDelta } : {}) }
}

function extractEvidence(report: string): TaskEvidence[] {
  const evidence: TaskEvidence[] = []
  const seen = new Set<string>()
  const citations = /(?:^|[\s(\[`'"*])([./A-Za-z0-9_-]+):([1-9][0-9]*)(?=[:\s)\],;`'"*]|$)/gm
  for (const match of report.matchAll(citations)) {
    const path = match[1]!
    const line = Number(match[2])
    if (!Number.isSafeInteger(line) || seen.has(`${path}:${line}`)) continue
    seen.add(`${path}:${line}`)
    evidence.push({ kind: 'file_line', path, line })
    if (evidence.length === 8) break
  }
  return evidence
}

export function createExplorerTool(
  callModel: CallModel,
  countInputTokens: CountInputTokens,
): Tool {
  let launched = 0

  return {
    definition: {
      name: 'task',
      description: 'Delegate a bounded, read-only repository investigation to an isolated explorer. Supply a self-contained handoff. Cite file:line evidence in the report; independently check it with Read or Grep before acting.',
      input_schema: {
        type: 'object',
        properties: {
          objective: { type: 'string' },
          scope: { type: 'string' },
          known_facts: { type: 'string' },
          evidence_required: { type: 'string' },
          non_goals: { type: 'string' },
        },
        required: ['objective', 'scope', 'known_facts', 'evidence_required', 'non_goals'],
      },
    },
    prepare(input) {
      const handoff = parseHandoff(input)
      const prompt = `Read-only investigation handoff:\n${JSON.stringify(handoff, null, 2)}`
      return {
        execute: async (env: ExecutionEnv, signal: AbortSignal, context): Promise<ToolResult> => {
          signal.throwIfAborted()
          if (launched >= MAX_EXPLORERS_PER_RUN) {
            return taskError('TASK_LIMIT', 'At most two explorers may be launched in one parent run.', 'failed')
          }
          launched += 1
          const child = await runAgent({
            messages: [{ role: 'user', content: prompt }],
            system: EXPLORER_SYSTEM,
            callModel,
            countInputTokens,
            tools: EXPLORER_TOOLS,
            env,
            signal,
            maxTurns: 6,
            afterToolCall: truncateToolCallResult,
            onEvent: (event) => {
              if (event.type !== 'task_event') context?.emitChildEvent(event)
            },
          })
          if (child.reason !== 'done') {
            const code = child.reason === 'no_progress' ? 'TASK_NO_PROGRESS' :
              child.reason === 'aborted' ? 'TASK_ABORTED' : 'TASK_INCOMPLETE'
            return taskError(code, `Explorer stopped with ${child.reason}.`, child.reason, child.usageDelta)
          }
          const report = finalText(child.messages)
          if (!report) {
            return taskError('TASK_EMPTY_REPORT', 'Explorer returned no text.', 'done', child.usageDelta)
          }
          const boundedReport = truncateToolResult(report, MAX_REPORT_CHARS)
          const evidence = extractEvidence(boundedReport)
          if (evidence.length === 0) {
            return taskError('TASK_MISSING_EVIDENCE',
              'Explorer report has no file:line evidence. Ask for a verifiable report.',
              'done', child.usageDelta)
          }
          const details: TaskDetails = {
            status: 'accepted', reason: 'done', report: boundedReport,
            evidence: evidence as [TaskEvidence, ...TaskEvidence[]], unverified: true,
          }
          return {
            isError: false,
            content: `Unverified explorer report; check each file:line with Read or Grep before acting.\n${boundedReport}`,
            details,
            usageDelta: child.usageDelta,
          }
        },
      }
    },
  }
}
