import type Anthropic from '@anthropic-ai/sdk'
import type { BeforeToolCallResult, RunResult, ToolCallContext } from './agent.js'
import type { SessionDraft, SessionState, Todo } from './session.js'
import { parseTodos } from './session.js'
import { mergeUsage } from './usage.js'
import type { Tool } from './tools.js'

export function createSessionDraft(state: SessionState): SessionDraft {
  return {
    todos: state.todos.map((todo) => ({ ...todo })),
    planMode: state.planMode,
  }
}

export function todoContextMessage(todos: Todo[]): Anthropic.MessageParam {
  return {
    role: 'user',
    content: [{ type: 'text', text: `<current-todos replacement="true">\n${JSON.stringify(todos)}\n</current-todos>` }],
  }
}

export function planContextMessage(planMode: boolean): Anthropic.MessageParam {
  return {
    role: 'user',
    content: [{ type: 'text', text: planMode
      ? '<plan-mode enabled="true">Investigate and propose a plan. Approval requiring tools are blocked until plan mode is exited. Exiting requires host confirmation; approval for a plan never grants tool permission.</plan-mode>'
      : '<plan-mode enabled="false">Plan mode is off. Normal tool approval still applies.</plan-mode>' }],
  }
}

export function settleSession(
  current: SessionState,
  run: RunResult,
  draft: SessionDraft,
): SessionState {
  const todos = parseTodos(draft.todos)
  if (!todos) throw new Error('Refusing invalid Todo draft')
  const messages = [...run.messages]
  if (JSON.stringify(todos) !== JSON.stringify(current.todos)) {
    messages.push(todoContextMessage(todos))
  }
  if (draft.planMode !== current.planMode) {
    messages.push(planContextMessage(draft.planMode))
  }
  return {
    messages,
    usageTotals: mergeUsage(current.usageTotals, run.usageDelta),
    todos,
    planMode: draft.planMode,
    skills: [...current.skills],
  }
}

export function planModeBlock(
  draft: SessionDraft,
  context: ToolCallContext,
): BeforeToolCallResult | undefined {
  if (!draft.planMode || !context.approval) return undefined
  return {
    action: 'block',
    reason: `Plan mode blocks ${context.approval.description}. Investigate with read-only tools and present a plan.`,
  }
}

export function planningTools(
  draft: SessionDraft,
  confirmExit: (plan: string, signal: AbortSignal) => Promise<boolean>,
): Tool[] {
  return [
    {
      definition: {
        name: 'todo_write',
        description: 'Replace the entire current Todo list. Keep at most one task in_progress. Use this to track a multi-step task.',
        input_schema: {
          type: 'object',
          properties: {
            todos: {
              type: 'array',
              maxItems: 30,
              items: {
                type: 'object',
                properties: {
                  content: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
                },
                required: ['content', 'status'],
              },
            },
          },
          required: ['todos'],
        },
      },
      prepare(input) {
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          throw new Error('todo_write input must be an object')
        }
        const todos = parseTodos((input as Record<string, unknown>).todos)
        if (!todos) throw new Error('Invalid Todo list: use unique nonempty items and at most one in_progress')
        return {
          execute: (_env, signal) => {
            signal.throwIfAborted()
            draft.todos = todos.map((todo) => ({ ...todo }))
            return { isError: false, content: JSON.stringify(draft.todos) }
          },
        }
      },
    },
    {
      definition: {
        name: 'enter_plan_mode',
        description: 'Enter plan mode to investigate and propose a plan before making changes.',
        input_schema: { type: 'object', properties: {} },
      },
      prepare(input) {
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          throw new Error('enter_plan_mode input must be an object')
        }
        return {
          execute: (_env, signal) => {
            signal.throwIfAborted()
            draft.planMode = true
            return { isError: false, content: 'Plan mode enabled. Approval requiring tools are blocked.' }
          },
        }
      },
    },
    {
      definition: {
        name: 'exit_plan_mode',
        description: 'Present a concrete plan and request host confirmation to exit plan mode. This does not approve later tool calls.',
        input_schema: {
          type: 'object',
          properties: { plan: { type: 'string', description: 'The complete proposed plan for host review.' } },
          required: ['plan'],
        },
      },
      prepare(input) {
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          throw new Error('exit_plan_mode input must be an object')
        }
        const plan = (input as Record<string, unknown>).plan
        if (typeof plan !== 'string' || plan.trim() === '' || plan.length > 8_000) {
          throw new Error('exit_plan_mode requires a nonempty plan of at most 8000 characters')
        }
        return {
          execute: async (_env, signal) => {
            signal.throwIfAborted()
            if (!draft.planMode) {
              return { isError: false, content: 'Plan mode is already off.' }
            }
            if (!await confirmExit(plan, signal)) {
              return {
                isError: true,
                error: { code: 'PLAN_EXIT_DENIED', message: 'Host did not approve exiting plan mode.' },
                content: 'Host did not approve exiting plan mode. Remain in plan mode.',
              }
            }
            signal.throwIfAborted()
            draft.planMode = false
            return { isError: false, content: 'Plan mode disabled. Normal tool approval still applies.' }
          },
        }
      },
    },
  ]
}
