import type { Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import type {
  BeforeToolCallResult,
  ToolCallContext,
} from './agent.js'
import type { ExecutionEnv } from './env.js'
import {
  approvalKey,
  type ApprovalChoice,
} from './permission.js'
import type { ApprovalRequest } from './tools.js'

export type NonInteractiveApprovalPolicy =
  | 'deny'
  | 'allow_all_recorded'

export type ApprovalRecord = {
  key: string
  description: string
  decision: ApprovalChoice
  source:
    | 'terminal'
    | 'session_cache'
    | 'non_interactive'
    | 'input_error'
  at: string
}

export type TerminalApprovalOptions = {
  env: ExecutionEnv
  rl: { question(prompt: string, options?: { signal?: AbortSignal }): Promise<string> }
  stderr: Writable
  stdinIsTTY: boolean
  allowedForSession: Set<string>
  nonInteractivePolicy?: NonInteractiveApprovalPolicy
  records?: ApprovalRecord[]
  now?: () => Date
}

function promptText(value: string): string {
  return stripVTControlCharacters(value)
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function finishDecision(
  options: TerminalApprovalOptions,
  request: ApprovalRequest,
  key: string,
  decision: ApprovalChoice,
  source: ApprovalRecord['source'],
): BeforeToolCallResult {
  options.records?.push({
    key,
    description: request.description,
    decision,
    source,
    at: (options.now?.() ?? new Date()).toISOString(),
  })

  if (decision !== 'deny') {
    return { action: 'continue' }
  }

  const reason = source === 'input_error'
    ? `Permission denied because approval input failed for ${request.description}.`
    : source === 'non_interactive'
      ? `Permission denied by non-interactive policy for ${request.description}.`
      : `User denied permission for ${request.description}. Do not repeat the same tool call; explain the constraint and choose a safer alternative.`

  return { action: 'block', reason }
}

export async function applyTerminalApproval(
  context: ToolCallContext,
  signal: AbortSignal,
  options: TerminalApprovalOptions,
): Promise<BeforeToolCallResult> {
  signal.throwIfAborted()

  const request = context.approval
  if (!request) {
    return { action: 'continue' }
  }
  const key = approvalKey(request.scope, options.env)

  if (options.allowedForSession.has(key)) {
    return finishDecision(
      options,
      request,
      key,
      'session',
      'session_cache',
    )
  }

  if (!options.stdinIsTTY) {
    const decision =
      options.nonInteractivePolicy === 'allow_all_recorded'
        ? 'once'
        : 'deny'
    return finishDecision(
      options,
      request,
      key,
      decision,
      'non_interactive',
    )
  }

  try {
    const description = promptText(request.description)
    options.stderr.write(
      `Allow ${description}? [y]es / [a]lways / [N]o: `,
    )
    const answer = (
      await options.rl.question('', { signal })
    ).trim().toLowerCase()
    const decision: ApprovalChoice =
      answer === 'y' || answer === 'yes'
        ? 'once'
        : answer === 'a' || answer === 'always'
          ? 'session'
          : 'deny'

    if (decision === 'session') {
      options.allowedForSession.add(key)
    }

    return finishDecision(
      options,
      request,
      key,
      decision,
      'terminal',
    )
  } catch (error) {
    if (signal.aborted) throw error
    const message = promptText(
      error instanceof Error ? error.message : String(error),
    )
    options.stderr.write(
      `approval_error> ${message}; denied\n`,
    )
    return finishDecision(
      options,
      request,
      key,
      'deny',
      'input_error',
    )
  }
}
