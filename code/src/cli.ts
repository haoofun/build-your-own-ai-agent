#!/usr/bin/env node
import path from 'node:path'
import { access } from 'node:fs/promises'
import type { BeforeToolCall } from './agent.js'
import { runAgent } from './agent.js'
import { createNodeEnv } from './env.js'
import { createAnthropicRuntime } from './model.js'
import { callModelWithRetry } from './retry.js'
import { buildSystemPrompt, contextUpdateBlocks, readContextSnapshot, type ContextSnapshot } from './system.js'
import { commitSessionSnapshot, loadSessionSnapshot, type SessionState } from './session.js'
import { createSessionDraft, planContextMessage, planModeBlock, settleSession, todoContextMessage } from './planning.js'
import { estimateCostUsd } from './usage.js'
import { truncateToolCallResult } from './context.js'
import { skillMessages } from './skills.js'
import { compactSession, skillSession } from './commands.js'
import { createParentTools } from './tool-assembly.js'
import { closeMcpConnections, loadMcpConfig, startMcpServers } from './mcp.js'
import { createSafeRenderer, terminalText } from './renderer.js'
import { applyTerminalApproval } from './terminal-approval.js'
import { createTerminalInput, InputClosedError } from './terminal-input.js'
import { formatHelp } from './help.js'

const COMPACTION = { contextWindow: 200_000, reserveTokens: 24_000, keepRecentTokens: 16_000, summaryMaxTokens: 2048 }
class SessionCommitError extends Error {}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const flags = new Set(['--help', '--version', '--verbose', '--offline-smoke', '--no-mcp'])
  const values = new Set(['--prompt', '--session', '--model', '--max-turns'])
  const options = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (flags.has(arg)) options.set(arg, 'true')
    else if (values.has(arg) && args[i + 1] && !args[i + 1]!.startsWith('--')) options.set(arg, args[++i]!)
    else throw new Error(`Unknown or incomplete argument: ${arg}`)
  }
  if (options.has('--help')) { process.stdout.write(`${formatHelp()}\n`); return }
  if (options.has('--version')) { process.stdout.write('1.0.0\n'); return }
  if (options.has('--offline-smoke')) {
    const { runOfflineSmoke } = await import('./offline-smoke.js')
    await runOfflineSmoke({ cwd: process.cwd(), stdout: process.stdout, stderr: process.stderr })
    return
  }
  const maxTurns = Number(options.get('--max-turns') ?? '30')
  if (!Number.isSafeInteger(maxTurns) || maxTurns <= 0) throw new Error('--max-turns must be a positive integer')
  const env = createNodeEnv()
  let sessionFile = env.absolutePath(options.get('--session') ?? '.byoaa/session.jsonl')
  const loaded = await loadSessionSnapshot(sessionFile, env.cwd)
  let session = loaded.snapshot.state
  if (loaded.warning) process.stderr.write(`${loaded.warning}\n`)
  let snapshot: ContextSnapshot | undefined
  let runtime: ReturnType<typeof createAnthropicRuntime> | undefined
  const model = options.get('--model') ?? 'claude-haiku-4-5-20251001'
  const getRuntime = () => {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('Please set ANTHROPIC_API_KEY')
    return runtime ??= createAnthropicRuntime({
      apiKey: process.env.ANTHROPIC_API_KEY, model, maxTokens: 8192,
      baseURL: process.env.ANTHROPIC_BASE_URL,
    })
  }
  const callModel: ReturnType<typeof createAnthropicRuntime>['callModel'] = (request) =>
    callModelWithRetry(getRuntime().callModel, request)
  const countInputTokens: ReturnType<typeof createAnthropicRuntime>['countInputTokens'] = (request) =>
    getRuntime().countInputTokens(request)
  const input = createTerminalInput(process.stdin, process.stderr, process.stdin.isTTY === true)
  const allowedForSession = new Set<string>()
  let active: AbortController | undefined
  let stopping = false
  const interrupt = () => {
    if (active && !active.signal.aborted) active.abort(new Error('Cancelled by user'))
    else { stopping = true; input.close() }
  }
  const terminate = () => { stopping = true; active?.abort(new Error('Terminated')); input.close() }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  input.onInterrupt(interrupt)
  const warn = (message: string) => process.stderr.write(`${terminalText(message)}\n`)
  const confirmPlan = async (plan: string, signal: AbortSignal) => {
    if (!process.stdin.isTTY) return false
    const answer = await input.question(`\nProposed plan:\n${terminalText(plan)}\nApprove this plan? [y/N] `, { signal })
    signal.throwIfAborted()
    return /^(y|yes)$/i.test(answer.trim())
  }
  const parentTools = (state: SessionState, remote = mcp.tools) => createParentTools({
    draft: createSessionDraft(state), confirmPlan, callModel, countInputTokens, remote,
  })
  const commit = async (next: SessionState) => {
    try { session = await commitSessionSnapshot(sessionFile, env.cwd, next) }
    catch (cause) { throw new SessionCommitError('Session save status is unknown; stopping.', { cause }) }
  }
  const readPinned = async (signal: AbortSignal, state = session) => {
    const current = await readContextSnapshot(env, undefined, signal)
    return [
      { role: 'user' as const, content: contextUpdateBlocks(undefined, current) },
      todoContextMessage(state.todos), planContextMessage(state.planMode), ...skillMessages(state.skills),
    ]
  }
  let mcp: Awaited<ReturnType<typeof startMcpServers>> = { tools: [], connections: [] }
  try {
    active = new AbortController()
    if (!options.has('--no-mcp')) {
      try {
        const config = await loadMcpConfig(env.cwd)
        mcp = await startMcpServers(config, new Set(parentTools(session, []).local.map((t) => t.definition.name)), env.cwd, active.signal, warn)
      } catch (error) {
        if (active.signal.aborted) throw error
        warn(`mcp> disabled: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    active = undefined
    if (process.stdin.isTTY && !options.has('--prompt')) warn(`model: ${model}; /help for commands`)
    let promptConsumed = false
    while (!stopping) {
      let line: string
      try {
        if (options.has('--prompt')) {
          if (promptConsumed) break
          line = options.get('--prompt')!
          promptConsumed = true
        } else line = await input.question(process.stdin.isTTY ? 'you> ' : '')
      } catch (error) { if (error instanceof InputClosedError) break; throw error }
      line = line.trim()
      if (!line) continue
      const controller = new AbortController()
      active = controller
      const signal = controller.signal
      try {
        if (line.startsWith('/')) {
          const separator = line.search(/\s/)
          const command = separator < 0 ? line : line.slice(0, separator)
          const argument = separator < 0 ? '' : line.slice(separator).trim()
          switch (command) {
            case '/exit': stopping = true; break
            case '/help': process.stdout.write(`${formatHelp()}\n`); break
            case '/plan': {
              if (argument !== '' && argument !== 'off') throw new Error('Usage: /plan [off]')
              const enabled = argument !== 'off'
              if (session.planMode !== enabled) await commit({ ...session, planMode: enabled, messages: [...session.messages, planContextMessage(enabled)] })
              process.stdout.write(`plan> ${enabled ? 'on' : 'off'}\n`)
              break
            }
            case '/cost':
              process.stdout.write(`usage> ${JSON.stringify(session.usageTotals)}\n`)
              process.stdout.write(`cost> $${estimateCostUsd(session.usageTotals).toFixed(6)} (Haiku 4.5 reference price; custom models may differ)\n`)
              break
            case '/skill': {
              const next = await skillSession(session, argument, env, signal)
              if (next !== session) await commit(next)
              process.stdout.write('skill> loaded (identical bodies are deduplicated)\n')
              break
            }
            case '/context': {
              const table = parentTools(session)
              const candidate = await readContextSnapshot(env, undefined, signal)
              const updates = contextUpdateBlocks(snapshot, candidate)
              const request = {
                messages: [...session.messages, ...(updates.length ? [{ role: 'user' as const, content: updates }] : [])],
                system: buildSystemPrompt(), signal,
              }
              const local = await countInputTokens({ ...request, tools: table.local.map((t) => t.definition) })
              const all = await countInputTokens({ ...request, tools: table.all.map((t) => t.definition) })
              process.stdout.write(`context> ${all} estimated input tokens before the next task; ${Math.max(0, all - local)} from MCP definitions\n`)
              break
            }
            case '/compact': {
              const result = await compactSession({
                current: session, config: COMPACTION, callModel, countInputTokens,
                system: buildSystemPrompt(), signal,
                tools: parentTools(session).all.map((t) => t.definition), pinned: await readPinned(signal),
              })
              await commit(result.next)
              if ('error' in result) throw result.error
              snapshot = undefined
              process.stdout.write('compact> saved\n')
              break
            }
            case '/resume': {
              if (!argument) throw new Error('Usage: /resume <file>')
              const file = env.absolutePath(argument)
              await access(file)
              const candidate = await loadSessionSnapshot(file, env.cwd, { allowCwdMismatch: true })
              if (candidate.snapshot.cwd !== env.cwd) {
                if (!process.stdin.isTTY) throw new Error('Cross-cwd resume requires interactive confirmation')
                const answer = await input.question(`Session cwd ${JSON.stringify(candidate.snapshot.cwd)}; continue in ${JSON.stringify(env.cwd)}? [y/N] `, { signal })
                if (!/^(y|yes)$/i.test(answer.trim())) throw new Error('Resume cancelled')
              }
              signal.throwIfAborted()
              session = candidate.snapshot.state
              sessionFile = file
              snapshot = undefined
              allowedForSession.clear()
              if (candidate.warning) warn(candidate.warning)
              process.stdout.write(`resume> ${terminalText(file)}\n`)
              break
            }
            default: throw new Error(`Unknown command: ${command}`)
          }
          continue
        }
        const draft = createSessionDraft(session)
        const table = createParentTools({ draft, confirmPlan, callModel, countInputTokens, remote: mcp.tools })
        const nextSnapshot = await readContextSnapshot(env, undefined, signal)
        const updates = contextUpdateBlocks(snapshot, nextSnapshot)
        const beforeToolCall: BeforeToolCall = async (context, currentSignal) => {
          const blocked = planModeBlock(draft, context)
          if (blocked) return blocked
          return applyTerminalApproval(context, currentSignal, {
            env, rl: input, stderr: process.stderr, stdinIsTTY: process.stdin.isTTY === true, allowedForSession,
          })
        }
        const renderer = createSafeRenderer({
          stdout: process.stdout, stderr: process.stderr,
          stdoutIsTTY: process.stdout.isTTY === true && process.stderr.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== 'dumb',
          columns: process.stdout.columns ?? 80, verbose: options.has('--verbose'),
        })
        let compacted = false
        try {
          const result = await runAgent({
            messages: [...session.messages, ...(updates.length ? [{ role: 'user' as const, content: updates }] : []), { role: 'user', content: line }],
            rootTask: line, system: buildSystemPrompt(), callModel, countInputTokens,
            tools: table.all, env, signal, maxTurns, beforeToolCall,
            afterToolCall: truncateToolCallResult, compaction: COMPACTION,
            readPinned: (s) => readPinned(s, { ...session, todos: draft.todos, planMode: draft.planMode }),
            onEvent(event) { if (event.type === 'compaction_end') compacted = true; renderer.onEvent(event) },
          })
          await commit(settleSession(session, result, draft))
          snapshot = compacted ? undefined : nextSnapshot
          if (options.has('--prompt') && result.reason !== 'done') process.exitCode = 1
        } finally { renderer.close() }
      } catch (error) {
        if (error instanceof SessionCommitError) throw error
        warn(`error> ${error instanceof Error ? error.message : String(error)}`)
        if (options.has('--prompt')) process.exitCode = 1
      } finally { active = undefined }
    }
  } finally {
    input.close()
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', terminate)
    await closeMcpConnections(mcp.connections)
  }
}

// EPIPE is a normal downstream close (e.g. | head). Still take the cleanup path.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') process.stderr.write(`output_error> ${error.message}\n`)
  process.exitCode = error.code === 'EPIPE' ? 0 : 1
  process.emit('SIGTERM')
})
try { await main() }
catch (error) { process.stderr.write(`${terminalText(error instanceof Error ? error.message : String(error))}\n`); process.exitCode = 1 }
