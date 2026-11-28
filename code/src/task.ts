import type Anthropic from '@anthropic-ai/sdk'
import { runAgent } from './agent.js'
import { truncateToolCallResult } from './context.js'
import type { ExecutionEnv } from './env.js'
import type { CallModel, CountInputTokens, SystemPrompt } from './model.js'
import { tools, type Tool, type ToolResult } from './tools.js'

const EXPLORER_TOOLS = tools.filter((tool) =>
  tool.definition.name === 'read_file' || tool.definition.name === 'grep',
)
const MAX_EXPLORERS_PER_RUN = 2

const EXPLORER_SYSTEM: SystemPrompt = [{
  type: 'text',
  text: `You are a read-only repository explorer. Investigate the assigned question with read_file and grep.
Report file paths and line numbers or exact tool output for every conclusion. If the handoff lacks
necessary context, say what is missing rather than guessing. You cannot change files, run commands,
update Todo, or delegate. Your report is unverified until the parent checks it.`,
}]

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

function taskError(code: string, message: string, details?: unknown): ToolResult {
  return { isError: true, error: { code, message }, content: message, details }
}

export function createExplorerTool(
  callModel: CallModel,
  countInputTokens: CountInputTokens,
): Tool {
  let launched = 0

  return {
    definition: {
      name: 'task',
      description: 'Delegate a bounded, read-only repository investigation to an isolated explorer. Supply a self-contained handoff. Its report is unverified; independently check it before acting. Child usage is shown in the result but is not yet included in the parent /cost total.',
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
        execute: async (env: ExecutionEnv, signal: AbortSignal): Promise<ToolResult> => {
          signal.throwIfAborted()
          if (launched >= MAX_EXPLORERS_PER_RUN) {
            return taskError('TASK_LIMIT', 'At most two explorers may be launched in one parent run.')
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
          })
          signal.throwIfAborted()
          const details = { reason: child.reason, usageDelta: child.usageDelta, unverified: true }
          const usage = `Child usage, excluded from parent /cost: ${JSON.stringify(child.usageDelta)}`
          if (child.reason !== 'done') {
            const code = child.reason === 'no_progress' ? 'TASK_NO_PROGRESS' : 'TASK_INCOMPLETE'
            return taskError(code, `Explorer stopped with ${child.reason}. ${usage}`, details)
          }
          const report = finalText(child.messages)
          if (!report) {
            return taskError('TASK_EMPTY_REPORT', `Explorer returned no text. ${usage}`, details)
          }
          return {
            isError: false,
            content: `Unverified explorer report; independently check before acting.\n${report}\n\n${usage}`,
            details,
          }
        },
      }
    },
  }
}
