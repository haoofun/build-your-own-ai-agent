import assert from 'node:assert/strict'
import test from 'node:test'
import {
  connectLegacyMcp,
  defaultMcpEnvironment,
  McpProtocolError,
} from '../examples/mcp-handwritten-client/client.js'

const fixture = new URL(
  '../fixtures/mcp/legacy-server.mjs',
  import.meta.url,
).pathname

function config(mode = 'ok') {
  return {
    command: process.execPath,
    args: [fixture],
    env: { ...process.env, BYOAA_MCP_MODE: mode },
    requestTimeoutMs: 1000,
  }
}

test('does not inherit secrets unless config explicitly supplies them', () => {
  const env = defaultMcpEnvironment({
    PATH: '/usr/bin',
    HOME: '/tmp/home',
    ANTHROPIC_API_KEY: 'secret',
  })
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/tmp/home',
  })
})

test('negotiates, paginates and preserves tool errors', async () => {
  const signal = new AbortController().signal
  const { client, protocolVersion } = await connectLegacyMcp(
    config(), signal,
  )
  try {
    assert.equal(protocolVersion, '2025-11-25')
    assert.deepEqual(
      (await client.listTools(signal)).map((tool) => tool.name),
      ['echo', 'fail'],
    )
    const ok = await client.callTool(
      'echo', { text: 'hello' }, signal,
    )
    assert.equal(ok.isError, undefined)
    assert.equal(ok.content[0]?.text, 'hello')

    const toolError = await client.callTool('fail', {}, signal)
    assert.equal(toolError.isError, true)

    await assert.rejects(
      client.callTool('protocol-fail', {}, signal),
      (error) => error instanceof McpProtocolError &&
        error.code === -32601,
    )
  } finally {
    await client.close()
  }
})

test('rejects a repeated pagination cursor', async () => {
  const signal = new AbortController().signal
  const { client } = await connectLegacyMcp(
    config('repeat-cursor'), signal,
  )
  try {
    await assert.rejects(
      client.listTools(signal), /repeated cursor/,
    )
  } finally {
    await client.close()
  }
})

test('times out a silent request and remains closable', async () => {
  const signal = new AbortController().signal
  const { client } = await connectLegacyMcp(
    config('hang'), signal,
  )
  try {
    await assert.rejects(
      client.listTools(signal), /timed out/,
    )
  } finally {
    await client.close()
  }
})
