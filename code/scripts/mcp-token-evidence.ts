import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createAnthropicRuntime } from '../src/model.js'
import type Anthropic from '@anthropic-ai/sdk'
const file = process.argv[2] ?? 'evidence/final-live-successor.json'
const rawArtifact = await readFile(file, 'utf8')
const artifact = JSON.parse(rawArtifact)
assert.equal(artifact.status, 'pass')
const afterMessages = artifact.mcp.result.messages as Anthropic.MessageParam[]
const beforeMessages = structuredClone(afterMessages)
const rawContent = 'MCP_HEAD_NEEDLE_123\n' + 'generated payload data\n'.repeat(5000) + 'MCP_TAIL_NEEDLE_987\n'
assert.equal(rawContent.length, artifact.mcp.originalChars)
let name = '', replacements = 0
for (const message of beforeMessages) {
  if (!Array.isArray(message.content)) continue
  for (const block of message.content) {
    if (block.type === 'tool_use') name = block.name
    if (block.type === 'tool_result' && typeof block.content === 'string' && block.content.includes('MCP_HEAD_NEEDLE_123')) {
      assert.equal(block.content.length, artifact.mcp.governedChars)
      block.content = rawContent
      replacements++
    }
  }
}
assert.equal(replacements, 1)
const runtime = createAnthropicRuntime({ apiKey: process.env.ANTHROPIC_API_KEY!, model: artifact.model, maxTokens: 128, baseURL: process.env.ANTHROPIC_BASE_URL })
const request = { system: [{ type: 'text' as const, text: 'Use the requested tool.' }], tools: [{ name, input_schema: { type: 'object' as const, properties: { path: { type: 'string' } }, required: ['path'] } }], signal: AbortSignal.timeout(30_000) }
const before = await runtime.countInputTokens({ ...request, messages: beforeMessages })
const after = await runtime.countInputTokens({ ...request, messages: afterMessages })
assert.ok(before > after)
const result = {
  capturedAt: new Date().toISOString(), model: artifact.model,
  sourceArtifact: file, sourceSha256: createHash('sha256').update(rawArtifact).digest('hex'),
  method: 'count_tokens on the same saved structured transcript and one fixed matching tool definition; only tool_result content differs. Raw synthetic fixture reconstructed and length-checked against live artifact.',
  beforeInputTokens: before, afterInputTokens: after, reductionTokens: before - after,
  beforeCharacters: rawContent.length, afterCharacters: artifact.mcp.governedChars,
}
await writeFile('evidence/mcp-token-measurement.json', JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
process.stdout.write(JSON.stringify(result) + '\n')
