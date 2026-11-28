import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMcpServers, closeMcpConnections, publicMcpToolName, type McpServerConfig } from '../src/mcp.js'
import { createNodeEnv } from '../src/env.js'
import { truncateToolCallResult } from '../src/context.js'
import { runAgent } from '../src/agent.js'
import { modelUsage, testSystem } from './test-fixtures.js'
const fixture = fileURLToPath(new URL('../fixtures/mcp/legacy-server.mjs', import.meta.url))
const signal = () => new AbortController().signal
function config(mode = 'ok'): McpServerConfig {
  return { alias: 'fixture', command: process.execPath, args: [fixture, mode], protocol: 'legacy', requestTimeoutMs: 1500 }
}

test('SDK legacy path paginates, applies approval scope, distinguishes tool/protocol failures, and closes direct child', async () => {
  const result = await startMcpServers([config()], new Set(), process.cwd(), signal(), () => {})
  assert.equal(result.connections.length, 1)
  const pid = result.connections[0]!.pid!
  try {
    assert.equal(result.connections[0]!.protocolEra, 'legacy')
    assert.deepEqual(result.tools.map((t) => t.definition.name), ['mcp__fixture__echo', 'mcp__fixture__fail'])
    const echo = result.tools[0]!.prepare({ text: 'x'.repeat(30_000) })
    assert.deepEqual(echo.approval?.scope, { kind: 'mcp', server: 'fixture', tool: 'echo' })
    const content = await echo.execute(createNodeEnv(), signal())
    const governed = await truncateToolCallResult({ id: 'test', name: 'echo', input: {} }, content, signal())
    assert.ok(governed.content.length < content.content.length)
    const failure = await result.tools[1]!.prepare({}).execute(createNodeEnv(), signal())
    assert.equal(failure.isError && failure.error.code, 'MCP_TOOL_ERROR')
    const client = result.connections[0]!.client
    await assert.rejects(client.callTool({ name: 'protocol-fail', arguments: {} }, { timeout: 500 }))
  } finally { await closeMcpConnections(result.connections) }
  await closeMcpConnections(result.connections)
  assert.throws(() => process.kill(pid, 0), (error: NodeJS.ErrnoException) => error.code === 'ESRCH')
})

test('one invalid or colliding server is rejected atomically without losing a working server', async () => {
  const warnings: string[] = []
  const result = await startMcpServers([
    { ...config(), alias: 'good' },
    { ...config('collision'), alias: 'bad' },
    { ...config(), alias: 'conflicting' },
    { ...config('no-tools'), alias: 'empty' },
    { ...config('bad-schema'), alias: 'schema' },
    { ...config(), alias: 'broken', command: '/nonexistent/byoaa-test' },
  ], new Set(['mcp__conflicting__fail']), process.cwd(), signal(), (m) => warnings.push(m))
  try {
    assert.deepEqual(result.tools.map((t) => t.definition.name), ['mcp__good__echo', 'mcp__good__fail'])
    assert.equal(result.connections.length, 1)
    assert.equal(warnings.filter((m) => m.includes('skipped')).length, 5)
  } finally { await closeMcpConnections(result.connections) }
  assert.throws(() => publicMcpToolName('a'.repeat(70), 'b'))
})

test('timeout reports unknown execution and never retries a side effect', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'byoaa-mcp-test-'))
  const log = path.join(dir, 'calls.txt')
  const result = await startMcpServers([{ ...config('unknown-execution'), args: [fixture, 'unknown-execution', log], requestTimeoutMs: 1000 }], new Set(), dir, signal(), () => {})
  try {
    const response = await result.tools[0]!.prepare({}).execute(createNodeEnv(dir), signal())
    assert.equal(response.isError && response.error.code, 'MCP_EXECUTION_UNKNOWN')
    assert.equal(await readFile(log, 'utf8'), 'executed\n')
  } finally { await closeMcpConnections(result.connections); await rm(dir, { recursive: true, force: true }) }
})

test('auto negotiation reaches a modern-only SDK server and supports legacy fallback', async () => {
  for (const modern of [true, false]) {
    const result = await startMcpServers([{
      ...config(), protocol: 'auto', requestTimeoutMs: 3000,
      args: modern ? ['--import', 'tsx', fileURLToPath(new URL('../fixtures/mcp/modern-server.ts', import.meta.url))] : [fixture],
    }], new Set(), process.cwd(), signal(), () => {})
    try {
      assert.equal(result.connections.length, 1)
      assert.equal(result.connections[0]!.protocolEra, modern ? 'modern' : 'legacy')
      const response = await result.tools.find((t) => t.definition.name.endsWith('__echo'))!.prepare({ text: 'modern echo' }).execute(createNodeEnv(), signal())
      assert.equal(response.content, 'modern echo')
    } finally { await closeMcpConnections(result.connections) }
  }
})

test('runtime denies MCP before execution and cancellation settles paired messages', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'byoaa-mcp-abort-'))
  const log = path.join(dir, 'calls')
  const mcp = await startMcpServers([{ ...config('unknown-execution'), args: [fixture, 'unknown-execution', log], requestTimeoutMs: 2000 }], new Set(), dir, signal(), () => {})
  try {
    let turn = 0
    const run = await runAgent({
      messages: [{ role: 'user', content: 'call slow' }], system: testSystem(),
      callModel: async () => ++turn === 1 ? { content: [{ type: 'tool_use', id: 'm', name: mcp.tools[0]!.definition.name, input: {} }], stop_reason: 'tool_use', usage: modelUsage() } : { content: [{ type: 'text', text: 'blocked' }], stop_reason: 'end_turn', usage: modelUsage() },
      countInputTokens: async () => 1, tools: mcp.tools, env: createNodeEnv(dir), signal: signal(),
      beforeToolCall: async () => ({ action: 'block', reason: 'test deny' }), afterToolCall: truncateToolCallResult,
    })
    assert.equal(run.reason, 'done')
    await assert.rejects(readFile(log))
    const controller = new AbortController()
    const call = mcp.tools[0]!.prepare({}).execute(createNodeEnv(dir), controller.signal)
    setTimeout(() => controller.abort(new Error('cancelled')), 20)
    await assert.rejects(Promise.resolve(call))
  } finally { await closeMcpConnections(mcp.connections); await rm(dir, { recursive: true, force: true }) }
})
