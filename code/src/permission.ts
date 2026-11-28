import type { ExecutionEnv } from './env.js'
import type {
  ApprovalRequest,
  ApprovalScope,
} from './tools.js'

export type ApprovalChoice =
  | 'once'
  | 'session'
  | 'deny'

export type AskApproval = (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalChoice>

export function approvalKey(scope: ApprovalScope, env: ExecutionEnv): string {
  switch (scope.kind) {
    case 'path':
      return JSON.stringify(['path', env.absolutePath(scope.path)])
    case 'bash':
      return JSON.stringify(['bash', env.cwd, scope.command])
    case 'mcp':
      return JSON.stringify(['mcp', scope.server, scope.tool])
  }
}

export async function checkApproval(request: ApprovalRequest, env: ExecutionEnv, signal: AbortSignal, allowedForSession: Set<string>, ask: AskApproval): Promise<boolean> {
  signal.throwIfAborted()

  const key = approvalKey(request.scope, env)
  if (allowedForSession.has(key)) {
    return true
  }

  const choice = await ask(request, signal)
  signal.throwIfAborted()

  if (choice === 'deny') {
    return false
  }

  if (choice === 'session') {
    allowedForSession.add(key)
  }

  return true
}
