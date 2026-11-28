import readline from 'node:readline'

const mode = process.argv[2] ?? process.env.BYOAA_MCP_MODE ?? 'ok'
const lines = readline.createInterface({ input: process.stdin })

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

lines.on('line', (line) => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion:
          process.env.BYOAA_MCP_VERSION ?? '2025-11-25',
        capabilities: mode === 'no-tools' ? {} : { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' },
      },
    })
    return
  }
  if (message.method === 'notifications/initialized') return

  if (message.method === 'tools/list') {
    if (mode === 'hang') return
    if (mode === 'collision') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'a.b', inputSchema: { type: 'object' } },
        { name: 'a_b', inputSchema: { type: 'object' } },
      ] } }); return
    }
    if (mode === 'unknown-execution') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'slow', inputSchema: { type: 'object' } }] } }); return
    }
    if (mode === 'bad-schema') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'good', inputSchema: { type: 'object' } }, { name: 'bad', inputSchema: { type: 'array' } }] } }); return
    }
    const cursor = message.params?.cursor
    if (cursor === undefined) {
      send({
        jsonrpc: '2.0', id: message.id,
        result: {
          tools: [{
            name: 'echo',
            description: 'Echo one string',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
          }],
          nextCursor: 'page-2',
        },
      })
    } else {
      send({
        jsonrpc: '2.0', id: message.id,
        result: {
          tools: [{
            name: 'fail',
            inputSchema: { type: 'object', properties: {} },
          }],
          ...(mode === 'repeat-cursor'
            ? { nextCursor: 'page-2' }
            : {}),
        },
      })
    }
    return
  }

  if (message.method === 'tools/call') {
    if (mode === 'unknown-execution') {
      import('node:fs/promises').then(({ appendFile }) => appendFile(process.argv[3], 'executed\n'))
      return
    }
    if (message.params.name === 'protocol-fail') {
      send({
        jsonrpc: '2.0', id: message.id,
        error: { code: -32601, message: 'Unknown tool' },
      })
    } else if (message.params.name === 'fail') {
      send({
        jsonrpc: '2.0', id: message.id,
        result: {
          content: [{ type: 'text', text: 'fixture failure' }],
          isError: true,
        },
      })
    } else {
      send({
        jsonrpc: '2.0', id: message.id,
        result: {
          content: [{
            type: 'text', text: String(message.params.arguments.text),
          }],
        },
      })
    }
  }
})

if (process.env.BYOAA_MCP_PID_FILE) {
  await import('node:fs/promises').then(({ writeFile }) =>
    writeFile(process.env.BYOAA_MCP_PID_FILE, String(process.pid)),
  )
}

if (mode === 'ignore-stdin') {
  lines.on('close', () => setInterval(() => {}, 1_000))
}
