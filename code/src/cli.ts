import path from 'node:path'
import readline from 'node:readline/promises'
import {
  runAgent,
  type AgentEvent,
  type BeforeToolCall,
} from './agent.js'
import { nodeEnv } from './env.js'
import {
  countInputTokensAnthropic,
  callModelAnthropic,
  type ModelRequest,
  type ModelResponse,
} from './model.js'
import {
  checkApproval,
  type ApprovalChoice,
} from './permission.js'
import { callModelWithRetry } from './retry.js'
import {
  buildSystemPrompt,
  contextUpdateBlocks,
  readContextSnapshot,
  type ContextSnapshot,
} from './system.js'
import {
  tools,
  type ApprovalRequest,
} from './tools.js'
import { truncateToolCallResult } from './context.js'
import { createExplorerTool } from './task.js'
import {
  commitSessionSnapshot,
  loadSessionSnapshot,
} from './session.js'
import {
  createSessionDraft,
  planModeBlock,
  planningTools,
  planContextMessage,
  settleSession,
  todoContextMessage,
} from './planning.js'
import {
  estimateCostUsd,
} from './usage.js'

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Please set ANTHROPIC_API_KEY')
  process.exit(1)
}

const SESSION_FILE = path.join(nodeEnv.cwd, '.byoaa', 'session.jsonl')
const loaded = await loadSessionSnapshot(SESSION_FILE, nodeEnv.cwd)
if (loaded.warning) console.warn(loaded.warning)
let session = loaded.snapshot.state

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
})
const system = buildSystemPrompt()
let contextSnapshot: ContextSnapshot | undefined
let activeController: AbortController | undefined

async function callModel(request: ModelRequest): Promise<ModelResponse> {
  return await callModelWithRetry(
    callModelAnthropic,
    request,
  )
}

function renderEvent(event: AgentEvent): void {
  switch (event.type) {
    case 'text_delta':
      process.stdout.write(event.text)
      return
    case 'tool_start':
      console.log(
        `\ntool_use> ${event.name}: ${JSON.stringify(event.input)}`,
      )
      return
    case 'tool_end':
      console.log(
        `${event.result.isError ? 'tool_error' : 'tool_result'}> ${event.result.content}`,
      )
      return
    case 'model_retry':
      console.log(
        `\nretry> attempt ${event.attempt} in ${event.delayMs}ms: ${event.error}`,
      )
      return
    case 'context_usage':
      console.log(
        `\ncontext> next estimate ${event.nextEstimatedInputTokens}` +
        (event.lastObservedInputTokens === undefined
          ? ''
          : ` / last observed ${event.lastObservedInputTokens}`),
      )
      return
    case 'compaction_start':
      console.log(`\ncompaction> summarizing at ${event.beforeTokens} input tokens`)
      return
    case 'compaction_end':
      console.log(`compaction> ${event.beforeTokens} -> ${event.afterTokens} input tokens`)
      return
    case 'run_end':
      console.log(
        `\n  · ${event.usageDelta.inputTokens} in / ${event.usageDelta.outputTokens} out · ${event.reason}`,
      )
      if (event.reason === 'failed') {
        console.log(`error> [${event.error.code}] ${event.error.message}`)
      }
  }
}

const allowedForSession = new Set<string>()

async function askApproval(
  request: ApprovalRequest,
  signal: AbortSignal,
): Promise<ApprovalChoice> {
  const answer = (
    await rl.question(
      `Allow ${request.description}? [y]es / [a]lways / [N]o: `,
      { signal },
    )
  ).trim().toLowerCase()

  if (answer === 'y' || answer === 'yes') {
    return 'once'
  }
  if (answer === 'a' || answer === 'always') {
    return 'session'
  }
  return 'deny'
}

async function confirmPlanExit(plan: string, signal: AbortSignal): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  console.log(`\nProposed plan:\n${plan.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ')}\n`)
  const answer = (await rl.question(
    'The agent requests to exit plan mode. Approve this plan? [y/N]: ',
    { signal },
  )).trim().toLowerCase()
  return answer === 'y' || answer === 'yes'
}

function onInterrupt(): void {
  if (activeController && !activeController.signal.aborted) {
    activeController.abort()
    console.log('\nCancelling current run...')
    return
  }

  rl.close()
  process.exit(130)
}

// 交互式终端里 readline 开着 raw mode，Ctrl+C 不会被翻译成 SIGINT
// 信号，只有注册了 rl 的监听器，readline 才会转发而不是关掉自己。
// 非终端输入（管道、CI）没有 raw mode，仍然走 process 的信号。
process.on('SIGINT', onInterrupt)
rl.on('SIGINT', onInterrupt)

console.log(
  'model: claude-haiku-4-5 (input /exit to exit)',
)

while (true) {
  const line = (await rl.question('you> ')).trim()
  if (line === '/exit') break
  if (line === '') continue
  // readline loop 内，在普通 prompt 分支之前：
  if (line === '/cost') {
    console.log(
      `usage> ${session.usageTotals.inputTokens} input + ` +
      `${session.usageTotals.cacheReadInputTokens} cache read + ` +
      `${session.usageTotals.cacheCreationInputTokens} cache write / ` +
      `${session.usageTotals.outputTokens} output`,
    )
    console.log(
      `cost> $${estimateCostUsd(session.usageTotals).toFixed(6)} ` +
      '(Claude Haiku 4.5 list price)',
    )
    console.log('cost> Explorer child usage is excluded until chapter 16; each task result displays its child usage.')
    continue
  }

  if (line === '/plan' || line === '/plan off') {
    const enabled = line === '/plan'
    if (session.planMode !== enabled) {
      const nextSession = {
        ...session,
        messages: [...session.messages, planContextMessage(enabled)],
        planMode: enabled,
      }
      session = await commitSessionSnapshot(SESSION_FILE, nodeEnv.cwd, nextSession)
    }
    console.log(`plan> ${enabled ? 'on' : 'off'}`)
    continue
  }

  const controller = new AbortController()
  activeController = controller
  const draft = createSessionDraft(session)
  const beforeToolCall: BeforeToolCall = async (context, signal) => {
    const blocked = planModeBlock(draft, context)
    if (blocked) return blocked
    if (!context.approval) return { action: 'continue' }

    const allowed = await checkApproval(
      context.approval, nodeEnv, signal, allowedForSession, askApproval,
    )
    if (allowed) return { action: 'continue' }
    return {
      action: 'block',
      reason: `User denied permission for ${context.approval.description}. Do not repeat the same tool call; explain the constraint and choose a safer alternative.`,
    }
  }

  try {
    const nextSnapshot = await readContextSnapshot(
      nodeEnv,
      undefined,
      controller.signal,
    )
    const updates = contextUpdateBlocks(
      contextSnapshot,
      nextSnapshot,
    )
    const input = [
      ...session.messages,
      ...(updates.length === 0
        ? []
        : [{
            role: 'user' as const,
            content: updates,
          }]),
      { role: 'user' as const, content: line },
    ]

    let compactedDuringRun = false
    const result = await runAgent({
      messages: input,
      rootTask: line,
      system,
      callModel,
      tools: [...tools, ...planningTools(draft, confirmPlanExit), createExplorerTool(callModel, countInputTokensAnthropic)],
      env: nodeEnv,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === 'compaction_end') compactedDuringRun = true
        renderEvent(event)
      },
      beforeToolCall,
      countInputTokens: countInputTokensAnthropic,
      afterToolCall: truncateToolCallResult,
      compaction: {
        contextWindow: 200_000,
        reserveTokens: 24_000,
        keepRecentTokens: 16_000,
        summaryMaxTokens: 2_048,
      },
      // A tool may have changed CLAUDE.md or Git state during this run.
      // Re-read disk immediately before rebuilding pinned context.
      readPinned: async (signal) => {
        const current = await readContextSnapshot(nodeEnv, undefined, signal)
        return [{
          role: 'user',
          content: contextUpdateBlocks(undefined, current),
        }, todoContextMessage(draft.todos), planContextMessage(draft.planMode)]
      },
    })

    const nextSession = settleSession(session, result, draft)
    session = await commitSessionSnapshot(SESSION_FILE, nodeEnv.cwd, nextSession)
    // The compacted history contains a fresh snapshot, but the next prompt
    // should send a full snapshot again rather than diff against stale state.
    contextSnapshot = compactedDuringRun ? undefined : nextSnapshot
  } finally {
    activeController = undefined
  }
}

rl.close()
