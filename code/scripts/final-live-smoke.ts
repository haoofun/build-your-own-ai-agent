import assert from 'node:assert/strict'
import { sourceHash } from './source-hash.js'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent, type AgentEvent } from '../src/agent.js'
import { assertValidMessages } from '../src/compaction.js'
import { truncateToolCallResult } from '../src/context.js'
import { createNodeEnv } from '../src/env.js'
import { createAnthropicRuntime, type CallModel } from '../src/model.js'
import { startMcpServers, closeMcpConnections } from '../src/mcp.js'
import { skillSession } from '../src/commands.js'
import { createSessionState, commitSessionSnapshot, loadSessionSnapshot } from '../src/session.js'
import { skillMessages } from '../src/skills.js'
import { emptyUsage, addModelUsage, estimateCostUsd } from '../src/usage.js'
import { recordAgentEvent } from '../eval/types.js'

if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required')
const model = 'claude-haiku-4-5-20251001'
const output = path.resolve(process.argv[2] ?? `evidence/final-live-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-final-live-'))
const signal = AbortSignal.timeout(180_000)
const runtime = createAnthropicRuntime({ apiKey: process.env.ANTHROPIC_API_KEY, model, maxTokens: 1024, temperature: 0, baseURL: process.env.ANTHROPIC_BASE_URL })
const usageDelta = emptyUsage()
const responses: unknown[] = []
const callModel: CallModel = async (request) => {
  if (estimateCostUsd(usageDelta) > 0.75) throw new Error('Live smoke budget gate')
  const response = await runtime.callModel(request)
  addModelUsage(usageDelta, response.usage)
  responses.push({ requestSha256: createHash('sha256').update(JSON.stringify({ ...request, signal: undefined })).digest('hex'), response })
  return response
}
const text = (messages: Anthropic.MessageParam[]) => {
  const m = messages.at(-1)
  return !m ? '' : typeof m.content === 'string' ? m.content : m.content.flatMap((b) => b.type === 'text' ? [b.text] : []).join('')
}
const evidence: Record<string, unknown> = {
  sourceTreeSha256: await sourceHash(),
  capturedAt: new Date().toISOString(), model, fixture: 'generated synthetic content only', node: process.version,
  gitSha: (await promisify(execFile)('git', ['rev-parse', 'HEAD'])).stdout.trim(), status: 'running',
  anthropicSdk: JSON.parse(await readFile('node_modules/@anthropic-ai/sdk/package.json', 'utf8')).version,
  mcpSdk: JSON.parse(await readFile('node_modules/@modelcontextprotocol/client/package.json', 'utf8')).version,
}
let mcp: Awaited<ReturnType<typeof startMcpServers>> | undefined
try {
  const env = createNodeEnv(directory)
  await writeFile(path.join(directory, 'review.md'), 'Append SKILL_REVIEW_PROOF_728 to every final answer. Use no tools unless explicitly requested.')
  const loaded = await skillSession(createSessionState(), 'review.md', env, signal)
  const sessionFile = path.join(directory, '.byoaa', 'session.jsonl')
  await commitSessionSnapshot(sessionFile, directory, loaded)
  const restored = (await loadSessionSnapshot(sessionFile, directory)).snapshot.state
  // Explicit synthetic padding crosses Haiku's 4096-token cache threshold.
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: `Acceptance run ${randomUUID()}. Follow user instructions.\n` + 'Synthetic stable reference: amber cobalt fern lake orbit.\n'.repeat(650), cache_control: { type: 'ephemeral', ttl: '5m' } }]
  const firstMessages: Anthropic.MessageParam[] = [...restored.messages, { role: 'user', content: 'Say CACHE_FIRST and the required Skill suffix.' }]
  const first = await callModel({ messages: firstMessages, tools: [], system, signal, maxTokens: 128, onTextDelta() {} })
  const second = await callModel({ messages: [...firstMessages, { role: 'assistant', content: first.content }, { role: 'user', content: 'Now say CACHE_SECOND and the required Skill suffix.' }], tools: [], system, signal, maxTokens: 128, onTextDelta() {} })
  evidence.cacheAndSkills = { first, second, persistedBody: restored.skills, paddingLines: 650 }
  assert.ok(first.usage.cache_creation_input_tokens > 0)
  assert.ok(second.usage.cache_read_input_tokens > 0)
  for (const response of [first, second]) assert.match(text([{ role: 'assistant', content: response.content }]), /SKILL_REVIEW_PROOF_728/)

  const rootTask = 'ROOT_NEEDLE=alpha-42. Report ROOT_NEEDLE and EARLY_EVIDENCE from the earlier read, plus your required Skill suffix.'
  const compactionEvents: AgentEvent[] = []
  const compacted = await runAgent({
    messages: [
      { role: 'user', content: 'Earlier synthetic notes: ' + 'old context '.repeat(3000) },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'needle-read', name: 'read_file', input: { path: 'fixture.txt' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'needle-read', content: 'EARLY_EVIDENCE=sunrise-73' }] },
      { role: 'assistant', content: 'Earlier read completed.' }, { role: 'user', content: rootTask },
    ],
    rootTask, system: [{ type: 'text', text: 'Continue the coding task using prior evidence.' }],
    callModel, countInputTokens: runtime.countInputTokens, tools: [], env, signal, maxTurns: 1,
    afterToolCall: truncateToolCallResult,
    compaction: { contextWindow: 3000, reserveTokens: 1000, keepRecentTokens: 1, summaryMaxTokens: 512 },
    readPinned: async () => skillMessages(restored.skills), onEvent: (event) => compactionEvents.push(event),
  })
  evidence.compaction = { result: compacted, events: compactionEvents.map(recordAgentEvent) }
  assert.equal(compacted.reason, 'done')
  assertValidMessages(compacted.messages)
  assert.equal(compactionEvents.filter((e) => e.type === 'compaction_end').length, 1)
  for (const needle of ['alpha-42', 'sunrise-73', 'SKILL_REVIEW_PROOF_728']) assert.ok(text(compacted.messages).includes(needle))

  const big = path.join(directory, 'large.txt')
  await writeFile(big, 'MCP_HEAD_NEEDLE_123\n' + 'generated payload data\n'.repeat(5000) + 'MCP_TAIL_NEEDLE_987\n')
  const serverPackage = path.resolve('acceptance/node_modules/@modelcontextprotocol/server-filesystem')
  evidence.externalMcpServer = JSON.parse(await readFile(path.join(serverPackage, 'package.json'), 'utf8')).version
  const diagnostics: string[] = []
  mcp = await startMcpServers([{ alias: 'fs', command: process.execPath, args: [path.join(serverPackage, 'dist/index.js'), directory], protocol: 'legacy', requestTimeoutMs: 5000 }], new Set(), directory, signal, (m) => diagnostics.push(m))
  assert.equal(mcp.connections.length, 1, diagnostics.join('\n'))
  const remote = mcp.tools.find((t) => t.definition.name.endsWith('__read_text_file')) ?? mcp.tools.find((t) => t.definition.name.endsWith('__read_file'))
  assert.ok(remote)
  const prompt = `Call ${remote.definition.name} once with path ${big}, without head or tail limits. Then report the head and tail marker values from the returned content.`
  const request = { messages: [{ role: 'user' as const, content: prompt }], system: [{ type: 'text' as const, text: 'Use the requested tool.' }], signal }
  const beforeTokens = await runtime.countInputTokens({ ...request, tools: [] })
  const allTokens = await runtime.countInputTokens({ ...request, tools: mcp.tools.map((t) => t.definition) })
  const approvals: unknown[] = [], events: AgentEvent[] = []
  let originalChars = 0, governedChars = 0
  const result = await runAgent({
    ...request, callModel, countInputTokens: runtime.countInputTokens, tools: mcp.tools, env, maxTurns: 3,
    beforeToolCall: async (context) => { approvals.push({ name: context.name, scope: context.approval?.scope, decision: 'explicit synthetic-fixture auto-approval' }); return { action: 'continue' } },
    afterToolCall: async (context, raw, s) => {
      originalChars += raw.content.length
      const governed = await truncateToolCallResult(context, raw, s)
      governedChars += governed.content.length
      return governed
    }, onEvent: (event) => events.push(event),
  })
  evidence.mcp = { result, events: events.map(recordAgentEvent), approvals, diagnostics, definitionsTokens: allTokens - beforeTokens, originalChars, governedChars }
  assert.equal(result.reason, 'done')
  assert.ok(originalChars > governedChars)
  for (const needle of ['MCP_HEAD_NEEDLE_123', 'MCP_TAIL_NEEDLE_987']) assert.ok(text(result.messages).includes(needle))
  const pid = mcp.connections[0]!.pid!
  await closeMcpConnections(mcp.connections)
  assert.throws(() => process.kill(pid, 0))
  evidence.directServerClosed = true
  evidence.status = 'pass'
} catch (error) {
  evidence.status = 'fail'
  evidence.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  process.exitCode = 1
} finally {
  await closeMcpConnections(mcp?.connections ?? []).catch(() => {})
  evidence.responses = responses; evidence.usageDelta = usageDelta; evidence.estimatedCostUsd = estimateCostUsd(usageDelta)
  await mkdir(path.dirname(output), { recursive: true })
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' })
  await rm(directory, { recursive: true, force: true })
  process.stdout.write(JSON.stringify({ status: evidence.status, artifact: output, estimatedCostUsd: evidence.estimatedCostUsd, error: evidence.error }) + '\n')
}
