import { connectLegacyMcp } from './client.js'

const [command, ...args] = process.argv.slice(2)
if (!command) {
  throw new Error(
    'usage: npm run mcp:probe -- <command> [...args]',
  )
}

const controller = new AbortController()
process.once('SIGINT', () => {
  controller.abort(new Error('cancelled by SIGINT'))
})

const { client, protocolVersion } = await connectLegacyMcp(
  {
    command,
    args,
    onStderr: (text) => process.stderr.write(`[server] ${text}`),
    onWarning: (text) => console.warn(text),
  },
  controller.signal,
)

try {
  console.log(`protocol: ${protocolVersion}`)
  const tools = await client.listTools(controller.signal)
  for (const tool of tools) {
    console.log(`${tool.name} — ${tool.description ?? ''}`)
  }
} finally {
  await client.close()
}
