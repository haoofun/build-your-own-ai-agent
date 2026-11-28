import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import type Anthropic from '@anthropic-ai/sdk'
import { runAgent, type AgentEvent } from '../src/agent.js'
import { assertValidMessages, readRootTask } from '../src/compaction.js'
import type { ExecutionEnv } from '../src/env.js'
import {
  callModelAnthropic,
  countInputTokensAnthropic,
  MODEL,
} from '../src/model.js'
import { buildSystemPrompt } from '../src/system.js'

if (!process.env.ANTHROPIC_API_KEY) {
  throw new Error('ANTHROPIC_API_KEY is required')
}

const rootTask = 'ROOT_NEEDLE=alpha-42. Report the ROOT_NEEDLE value and the EARLY_EVIDENCE value from the earlier read result. Answer with both values only.'
const messages: Anthropic.MessageParam[] = [
  { role: 'user', content: `Earlier investigation notes: ${'old context '.repeat(900)}` },
  { role: 'assistant', content: [{
    type: 'tool_use', id: 'read-live', name: 'read_file', input: { path: 'fixture.txt' },
  }] },
  { role: 'user', content: [{
    type: 'tool_result', tool_use_id: 'read-live', content: 'EARLY_EVIDENCE=sunrise-73',
  }] },
  { role: 'assistant', content: 'The earlier read is complete.' },
  { role: 'user', content: rootTask },
]

const unusedEnv: ExecutionEnv = {
  cwd: '/fixture',
  absolutePath: (value) => value,
  readFile: async () => { throw new Error('unexpected read') },
  writeFile: async () => { throw new Error('unexpected write') },
  listFiles: async () => { throw new Error('unexpected list') },
  exec: async () => { throw new Error('unexpected exec') },
  execFile: async () => { throw new Error('unexpected execFile') },
}

const events: AgentEvent[] = []
const result = await runAgent({
  messages,
  rootTask,
  system: buildSystemPrompt(),
  tools: [],
  env: unusedEnv,
  signal: AbortSignal.timeout(60_000),
  maxTurns: 1,
  afterToolCall: async (_context, value) => value,
  callModel: callModelAnthropic,
  countInputTokens: countInputTokensAnthropic,
  compaction: {
    contextWindow: 1_000,
    reserveTokens: 200,
    keepRecentTokens: 1,
    summaryMaxTokens: 512,
  },
  readPinned: async () => [{
    role: 'user',
    content: [{ type: 'text', text: '<runtime-context>fixture only</runtime-context>' }],
  }],
  onEvent: (event) => events.push(event),
})

assert.equal(
  result.reason,
  'done',
  result.reason === 'failed'
    ? `${result.error.code}: ${result.error.message}`
    : result.reason,
)
assertValidMessages(result.messages)
assert.equal(result.messages.filter((message) => readRootTask(message) === rootTask).length, 1)
assert.equal(events.filter((event) => event.type === 'compaction_end').length, 1)
const final = result.messages.at(-1)
assert.equal(final?.role, 'assistant')
const finalText = typeof final.content === 'string'
  ? final.content
  : final.content.filter((block) => block.type === 'text').map((block) => block.text).join('')
assert.match(finalText, /alpha-42/)
assert.match(finalText, /sunrise-73/)

const evidence = {
  capturedAt: new Date().toISOString(),
  model: MODEL,
  result: result.reason,
  finalText,
  usageDelta: result.usageDelta,
  context: result.context,
  compaction: events.filter((event) =>
    event.type === 'compaction_start' || event.type === 'compaction_end'),
  assertions: ['one root task', 'paired tool messages', 'one compaction', 'both needles in final answer'],
}
await mkdir('evidence', { recursive: true })
await writeFile('evidence/ch12-live-smoke.json', JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify(evidence, null, 2))
