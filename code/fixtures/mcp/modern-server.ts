import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod/v4'

function buildServer(): McpServer {
  const server = new McpServer({
    name: 'modern-fixture',
    version: '1.0.0',
  })
  server.registerTool(
    'echo',
    {
      description: 'Echo one string',
      inputSchema: z.object({ text: z.string() }),
    },
    async ({ text }) => ({
      content: [{ type: 'text', text }],
    }),
  )
  return server
}

void serveStdio(buildServer, { legacy: 'reject' })
