import type Anthropic from '@anthropic-ai/sdk'
import {
  Client,
  ProtocolError,
  SdkError,
  type CallToolResult,
  type Tool as RemoteTool,
} from '@modelcontextprotocol/client'
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/client/stdio'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Tool, ToolResult } from './tools.js'

const MCP_CONFIG_FILE = '.byoaa-mcp.json'
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/

export type McpProtocolMode = 'legacy' | 'auto'

export type McpServerConfig = {
  alias: string
  command: string
  args: string[]
  protocol: McpProtocolMode
  requestTimeoutMs: number
}

export type McpConnection = {
  alias: string
  protocolEra: 'legacy' | 'modern' | undefined
  client: Client
  pid: number | null
  close(): Promise<void>
}

export type McpToolDetails = {
  kind: 'mcp'
  server: string
  tool: string
  errorKind?: 'tool' | 'protocol' | 'sdk' | 'unknown'
  code?: string | number
  content?: unknown
  structuredContent?: unknown
}

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
}

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string'
    ? error.code
    : undefined
}

function positiveInteger(
  value: unknown,
  fallback: number,
): number | undefined {
  if (value === undefined) return fallback
  return typeof value === 'number' &&
    Number.isSafeInteger(value) && value > 0
    ? value
    : undefined
}

function parseServerConfig(
  value: unknown,
): McpServerConfig | undefined {
  if (
    !isRecord(value) ||
    typeof value.alias !== 'string' ||
    value.alias.trim() === '' ||
    typeof value.command !== 'string' ||
    value.command.trim() === '' ||
    (
      value.args !== undefined &&
      (
        !Array.isArray(value.args) ||
        !value.args.every((item) => typeof item === 'string')
      )
    ) ||
    (
      value.protocol !== undefined &&
      value.protocol !== 'legacy' && value.protocol !== 'auto'
    )
  ) return undefined

  const requestTimeoutMs = positiveInteger(
    value.requestTimeoutMs,
    DEFAULT_REQUEST_TIMEOUT_MS,
  )
  if (requestTimeoutMs === undefined) return undefined

  return {
    alias: value.alias,
    command: value.command,
    args: (value.args ?? []) as string[],
    protocol: (value.protocol ?? 'legacy') as McpProtocolMode,
    requestTimeoutMs,
  }
}

export async function loadMcpConfig(
  cwd: string,
): Promise<McpServerConfig[]> {
  const file = path.join(cwd, MCP_CONFIG_FILE)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    throw error
  }

  const value: unknown = JSON.parse(raw)
  if (!isRecord(value) || !Array.isArray(value.servers)) {
    throw new Error(`${MCP_CONFIG_FILE}: servers must be an array`)
  }
  const servers = value.servers.map(parseServerConfig)
  if (servers.some((server) => server === undefined)) {
    throw new Error(`${MCP_CONFIG_FILE}: invalid server config`)
  }

  const parsed = servers as McpServerConfig[]
  const aliases = new Set<string>()
  for (const server of parsed) {
    if (aliases.has(server.alias)) {
      throw new Error(
        `${MCP_CONFIG_FILE}: duplicate alias ${server.alias}`,
      )
    }
    aliases.add(server.alias)
  }
  return parsed
}

type ConnectedServer = {
  config: McpServerConfig
  connection: McpConnection
  tools: RemoteTool[]
}

async function listAllTools(
  client: Client,
  config: McpServerConfig,
  signal: AbortSignal,
): Promise<RemoteTool[]> {
  const result = await client.listTools(
    undefined,
    { timeout: config.requestTimeoutMs, signal },
  )
  return result.tools
}

async function connectServer(
  config: McpServerConfig,
  cwd: string,
  signal: AbortSignal,
  warn: (message: string) => void,
): Promise<ConnectedServer> {
  const client = new Client(
    { name: 'byoaa', version: '1.0.0' },
    {
      versionNegotiation: {
        mode: config.protocol,
        ...(config.protocol === 'auto'
          ? {
              probe: {
                timeoutMs: Math.min(
                  config.requestTimeoutMs,
                  10_000,
                ),
                maxRetries: 0,
              },
            }
          : {}),
      },
    },
  )
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    cwd,
    // SDK 白名单只继承 HOME / PATH / SHELL 等安全启动变量，
    // 不把 ANTHROPIC_API_KEY 等父进程 secrets 交给第三方 server。
    env: getDefaultEnvironment(),
    stderr: 'pipe',
  })

  transport.stderr?.on('data', (chunk) => {
    warn(
      `[mcp:${config.alias}:stderr] ${String(chunk).trimEnd()}`,
    )
  })
  client.onerror = (error) => {
    warn(`[mcp:${config.alias}] ${error.message}`)
  }
  client.onclose = () => {
    warn(`[mcp:${config.alias}] connection closed`)
  }

  try {
    await client.connect(transport, {
      timeout: config.requestTimeoutMs,
      signal,
    })
    if (!client.getServerCapabilities()?.tools) throw new Error('MCP server does not advertise Tools capability')
    const tools = await listAllTools(client, config, signal)
    let closePromise: Promise<void> | undefined
    return {
      config,
      connection: {
        alias: config.alias,
        protocolEra: client.getProtocolEra(),
        client,
        pid: transport.pid,
        close: async () => {
          closePromise ??= client.close()
          await closePromise
        },
      },
      tools,
    }
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
}

export function sanitizeToolPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export function publicMcpToolName(
  alias: string,
  remoteName: string,
): string {
  const name =
    `mcp__${sanitizeToolPart(alias)}__` +
    sanitizeToolPart(remoteName)
  if (!TOOL_NAME.test(name)) {
    throw new Error(
      `MCP tool name is invalid or exceeds 64 characters: ${name}`,
    )
  }
  return name
}

function blockText(block: unknown): string {
  if (
    isRecord(block) &&
    block.type === 'text' &&
    typeof block.text === 'string'
  ) return block.text
  if (isRecord(block) && typeof block.type === 'string') {
    return `[MCP ${block.type} content omitted; see terminal details]`
  }
  return '[Invalid MCP content omitted; see terminal details]'
}

function resultContent(result: CallToolResult): string {
  const text = (result.content ?? []).map(blockText).join('\n')
  if (text !== '') return text
  if (result.structuredContent !== undefined) {
    return '[MCP structured content returned; see terminal details]'
  }
  return '[MCP tool returned no displayable content]'
}

function errorResult(
  config: McpServerConfig,
  remoteName: string,
  error: unknown,
): ToolResult {
  const message = error instanceof Error
    ? error.message
    : String(error)

  if (error instanceof ProtocolError) {
    return {
      isError: true,
      error: {
        code: 'MCP_PROTOCOL_ERROR',
        message,
      },
      content: `MCP protocol error from ${config.alias}/${remoteName}: ` +
        message,
      details: {
        kind: 'mcp',
        server: config.alias,
        tool: remoteName,
        errorKind: 'protocol',
        code: error.code,
      } satisfies McpToolDetails,
    }
  }
  if (error instanceof SdkError) {
    return {
      isError: true,
      error: {
        code: 'MCP_EXECUTION_UNKNOWN',
        message,
      },
      content: `MCP connection error from ${config.alias}/${remoteName}: ` +
        `${message}; remote execution outcome may be unknown`,
      details: {
        kind: 'mcp',
        server: config.alias,
        tool: remoteName,
        errorKind: 'sdk',
        code: error.code,
      } satisfies McpToolDetails,
    }
  }
  return {
    isError: true,
    error: {
      code: 'MCP_CALL_FAILED',
      message,
    },
    content: `MCP call failed for ${config.alias}/${remoteName}: ` +
      message,
    details: {
      kind: 'mcp',
      server: config.alias,
      tool: remoteName,
      errorKind: 'unknown',
    } satisfies McpToolDetails,
  }
}

function wrapRemoteTool(
  server: ConnectedServer,
  remote: RemoteTool,
  publicName: string,
): Tool {
  if (!isRecord(remote.inputSchema) || remote.inputSchema.type !== 'object') {
    throw new Error(
      `MCP ${server.config.alias}/${remote.name} has invalid inputSchema`,
    )
  }

  return {
    definition: {
      name: publicName,
      description:
        `[MCP ${server.config.alias}] ` +
        (remote.description ?? remote.name),
      input_schema:
        remote.inputSchema as Anthropic.Tool['input_schema'],
    },
    prepare(input) {
      if (!isRecord(input)) {
        throw new Error('MCP tool input must be an object')
      }

      return {
        approval: {
          scope: {
            kind: 'mcp',
            server: server.config.alias,
            tool: remote.name,
          },
          description:
            `Run MCP tool ${server.config.alias}/${remote.name} ` +
            `with ${JSON.stringify(input)}`,
        },
        execute: async (_env, signal) => {
          try {
            const result = await server.connection.client.callTool(
              { name: remote.name, arguments: input },
              {
                timeout: server.config.requestTimeoutMs,
                signal,
              },
            )
            const details: McpToolDetails = {
              kind: 'mcp',
              server: server.config.alias,
              tool: remote.name,
              ...(result.isError
                ? { errorKind: 'tool' as const }
                : {}),
              content: result.content ?? [],
              structuredContent: result.structuredContent,
            }
            const content = resultContent(result)
            return result.isError
              ? {
                  isError: true,
                  error: {
                    code: 'MCP_TOOL_ERROR',
                    message: content,
                  },
                  content,
                  details,
                }
              : {
                  isError: false,
                  content,
                  details,
                }
          } catch (error) {
            if (signal.aborted) {
              throw signal.reason instanceof Error
                ? signal.reason
                : error
            }
            return errorResult(server.config, remote.name, error)
          }
        },
      }
    },
  }
}

export type StartMcpResult = {
  tools: Tool[]
  connections: McpConnection[]
}

function compareTools(left: Tool, right: Tool): number {
  const a = left.definition.name
  const b = right.definition.name
  return a < b ? -1 : a > b ? 1 : 0
}

function stageServerTools(
  server: ConnectedServer,
  occupied: ReadonlySet<string>,
): Tool[] {
  const staged = new Map<string, Tool>()

  for (const remote of server.tools) {
    const publicName = publicMcpToolName(
      server.config.alias,
      remote.name,
    )
    if (occupied.has(publicName) || staged.has(publicName)) {
      throw new Error(
        `MCP tool name collision while registering ` +
        `${server.config.alias}/${remote.name}: ${publicName}`,
      )
    }
    staged.set(
      publicName,
      wrapRemoteTool(server, remote, publicName),
    )
  }

  return [...staged.values()].sort(compareTools)
}

export async function startMcpServers(
  configs: readonly McpServerConfig[],
  reservedNames: ReadonlySet<string>,
  cwd: string,
  signal: AbortSignal,
  warn: (message: string) => void,
): Promise<StartMcpResult> {
  const occupied = new Set(reservedNames)
  const tools: Tool[] = []
  const connections: McpConnection[] = []

  try {
    for (const config of configs) {
      let server: ConnectedServer | undefined
      try {
        server = await connectServer(config, cwd, signal, warn)
        const staged = stageServerTools(server, occupied)

        // 只有整批转换成功，才改变公开工具表。
        for (const tool of staged) {
          occupied.add(tool.definition.name)
          tools.push(tool)
        }
        connections.push(server.connection)
      } catch (error) {
        await server?.connection.close().catch(() => {})
        if (signal.aborted) throw error
        warn(
          `[mcp:${config.alias}] skipped: ` +
          (error instanceof Error ? error.message : String(error)),
        )
      }
    }
  } catch (error) {
    await closeMcpConnections(connections).catch(() => {})
    throw error
  }

  tools.sort(compareTools)
  return { tools, connections }
}

export async function closeMcpConnections(
  connections: readonly McpConnection[],
): Promise<void> {
  const results = await Promise.allSettled(
    connections.map((connection) => connection.close()),
  )
  const failed = results.filter(
    (result) => result.status === 'rejected',
  )
  if (failed.length > 0) {
    throw new AggregateError(
      failed.map((result) =>
        (result as PromiseRejectedResult).reason),
      `Failed to close ${failed.length} MCP connection(s)`,
    )
  }
}
