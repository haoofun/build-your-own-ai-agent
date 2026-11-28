import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runAgent, type AgentEvent } from '../src/agent.js'
import { assertValidMessages } from '../src/compaction.js'
import { truncateToolCallResult } from '../src/context.js'
import { createNodeEnv } from '../src/env.js'
import { callModelAnthropic, countInputTokensAnthropic, MODEL } from '../src/model.js'
import { createExplorerTool } from '../src/task.js'
import { tools } from '../src/tools.js'

if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required')

// Only generated fixture content leaves this machine in the live smoke.
const directory = await mkdtemp(path.join(os.tmpdir(), 'byoaa-ch16-live-'))
const source = path.join(directory, 'src')
await mkdir(source)
await writeFile(path.join(source, 'marker.ts'),
  "export function locateMarker() { return 'demo-marker-42' }\n")

try {
  const prompt = `In this synthetic fixture, find where locateMarker is defined.
First delegate the investigation to task with a self-contained handoff. After its report,
independently call read_file on the cited path to verify the definition.
Only then answer with the exact file:line. Use no write tools.`
  const events: AgentEvent[] = []
  const result = await runAgent({
    messages: [{ role: 'user', content: prompt }],
    system: [{ type: 'text', text: 'You are a coding assistant. Follow the requested investigation steps.' }],
    callModel: callModelAnthropic,
    countInputTokens: countInputTokensAnthropic,
    tools: [
      createExplorerTool(callModelAnthropic, countInputTokensAnthropic),
      ...tools.filter((tool) => tool.definition.name === 'read_file' || tool.definition.name === 'grep'),
    ],
    env: createNodeEnv(directory),
    signal: AbortSignal.timeout(90_000),
    maxTurns: 6,
    afterToolCall: truncateToolCallResult,
    onEvent: (event) => events.push(event),
  })

  const toolEnds = events.filter((event) => event.type === 'tool_end')
  const taskIndex = toolEnds.findIndex((event) => event.type === 'tool_end' && event.name === 'task')
  const verificationIndex = toolEnds.findIndex((event, index) => index > taskIndex &&
    event.type === 'tool_end' && event.name === 'read_file')
  const final = result.messages.at(-1)
  const finalText = final?.role === 'assistant'
    ? typeof final.content === 'string' ? final.content
      : final.content.filter((block) => block.type === 'text').map((block) => block.text).join('')
    : ''
  const evidence = {
    capturedAt: new Date().toISOString(),
    fixture: 'generated synthetic source only',
    model: MODEL,
    reason: result.reason,
    usageDelta: result.usageDelta,
    taskIndex,
    verificationIndex,
    taskAccepted: taskIndex >= 0 && toolEnds[taskIndex]?.type === 'tool_end' &&
      !toolEnds[taskIndex].result.isError,
    finalText,
    childText: events.filter((event) => event.type === 'task_event' && event.event.type === 'text_delta')
      .map((event) => event.type === 'task_event' && event.event.type === 'text_delta'
        ? event.event.text : '').join(''),
    messages: result.messages,
    eventSequence: events.map((event) => event.type === 'task_event'
      ? { type: event.type, taskId: event.taskId, childType: event.event.type }
      : { type: event.type, ...('name' in event ? { name: event.name } : {}) }),
  }
  await mkdir('evidence', { recursive: true })
  await writeFile('evidence/ch16-live-smoke.json', JSON.stringify(evidence, null, 2) + '\n')

  assert.equal(result.reason, 'done', result.reason === 'failed'
    ? `${result.error.code}: ${result.error.message}` : result.reason)
  assertValidMessages(result.messages)
  assert.ok(evidence.taskAccepted, 'explorer did not return an accepted report')
  assert.ok(verificationIndex > taskIndex, 'parent did not independently verify the explorer report')
  assert.match(finalText, /src\/marker\.ts:1/)
  console.log(JSON.stringify({
    reason: result.reason, usageDelta: result.usageDelta,
    taskIndex, verificationIndex, finalText,
  }, null, 2))
} finally {
  await rm(directory, { recursive: true, force: true })
}
