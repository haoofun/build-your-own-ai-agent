import type { Writable } from 'node:stream'
import { runAgent } from './agent.js'
import { createNodeEnv } from './env.js'
import type { CallModel, ModelUsage } from './model.js'
import { createPlainRenderer } from './renderer.js'
import { createParentTools } from './tool-assembly.js'
import { createSessionState } from './session.js'
import { createSessionDraft } from './planning.js'
import { truncateToolCallResult } from './context.js'

export const NEEDLE = 'BYOAA_OFFLINE_SMOKE_NEEDLE'
const zero = (): ModelUsage => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } })

export async function runOfflineSmoke(options: { cwd: string; stdout: Writable; stderr: Writable }): Promise<void> {
  let calls = 0
  const callModel: CallModel = async (request) => {
    if (++calls === 1) return {
      content: [{ type: 'tool_use', id: 'offline-read', name: 'read_file', input: { path: 'input.txt' } }],
      stop_reason: 'tool_use', usage: zero(),
    }
    const last = request.messages.at(-1)
    const result = last && Array.isArray(last.content) ? last.content.find((b) => b.type === 'tool_result') : undefined
    if (!result || result.type !== 'tool_result' || result.is_error || !String(result.content).includes(NEEDLE)) throw new Error('Offline smoke did not observe the fixture needle')
    request.onTextDelta('offline smoke complete')
    return { content: [{ type: 'text', text: 'offline smoke complete' }], stop_reason: 'end_turn', usage: zero() }
  }
  const countInputTokens = async () => 1
  const draft = createSessionDraft(createSessionState())
  const { all } = createParentTools({ draft, confirmPlan: async () => false, callModel, countInputTokens })
  const renderer = createPlainRenderer({ ...options, stdoutIsTTY: false, columns: 80, verbose: false })
  try {
    const result = await runAgent({
      messages: [{ role: 'user', content: 'Read input.txt and observe its needle.' }],
      system: [{ type: 'text', text: 'Offline package smoke.' }],
      callModel, countInputTokens, tools: all,
      env: createNodeEnv({ cwd: options.cwd, processEnv: { PATH: process.env.PATH } }),
      signal: new AbortController().signal, maxTurns: 2,
      beforeToolCall: async (context) => context.approval ? { action: 'block', reason: 'Offline smoke denies side effects' } : { action: 'continue' },
      afterToolCall: truncateToolCallResult, onEvent: renderer.onEvent,
    })
    if (result.reason !== 'done') throw new Error(`Offline smoke ended with ${result.reason}`)
    options.stdout.write('BYOAA_OFFLINE_SMOKE_OK\n')
  } finally { renderer.close() }
}
