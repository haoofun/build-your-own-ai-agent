import {
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import { createInterface } from 'node:readline'

const CLIENT_PROTOCOL_VERSION = '2025-11-25'
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2025-11-25',
  '2025-06-18',
])
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const MAX_LIST_PAGES = 64
const CLOSE_STDIN_GRACE_MS = 500
const CLOSE_TERM_GRACE_MS = 1_000
const CLOSE_KILL_GRACE_MS = 500
const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'PATHEXT',
] as const

type JsonRpcId = number

type JsonRpcResponse = {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

export type LegacyMcpConfig = {
  command: string
  args?: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  requestTimeoutMs?: number
  onStderr?(text: string): void
  onWarning?(text: string): void
}

export type McpToolDefinition = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpContentBlock = Record<string, unknown> & {
  type: string
}

export type McpToolResult = {
  content: McpContentBlock[]
  isError?: boolean
  structuredContent?: Record<string, unknown>
}

type PendingRequest = {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
  removeAbort(): void
}

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function defaultMcpEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  for (const key of SAFE_ENV_KEYS) {
    const value = source[key]
    if (value !== undefined) result[key] = value
  }
  return result
}

function parseTool(value: unknown): McpToolDefinition {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    value.name === '' ||
    !isRecord(value.inputSchema) ||
    (
      value.description !== undefined &&
      typeof value.description !== 'string'
    )
  ) throw new Error('Invalid MCP tool definition')

  return {
    name: value.name,
    ...(value.description === undefined
      ? {}
      : { description: value.description }),
    inputSchema: value.inputSchema,
  }
}

function parseToolResult(value: unknown): McpToolResult {
  if (!isRecord(value) || !Array.isArray(value.content)) {
    throw new Error('Invalid tools/call result')
  }
  const content = value.content.map((block) => {
    if (!isRecord(block) || typeof block.type !== 'string') {
      throw new Error('Invalid MCP content block')
    }
    return block as McpContentBlock
  })
  if (
    value.isError !== undefined &&
    typeof value.isError !== 'boolean'
  ) throw new Error('Invalid MCP isError field')
  if (
    value.structuredContent !== undefined &&
    !isRecord(value.structuredContent)
  ) throw new Error('Invalid MCP structuredContent field')

  return {
    content,
    ...(value.isError === undefined
      ? {}
      : { isError: value.isError }),
    ...(value.structuredContent === undefined
      ? {}
      : { structuredContent: value.structuredContent }),
  }
}

export class McpProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`MCP protocol error ${code}: ${message}`)
    this.name = 'McpProtocolError'
  }
}

export class LegacyMcpClient {
  readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<JsonRpcId, PendingRequest>()
  private nextId = 1
  private state: 'starting' | 'connected' | 'closing' | 'closed' =
    'starting'
  private closePromise: Promise<void> | undefined

  constructor(private readonly config: LegacyMcpConfig) {
    this.child = spawn(config.command, config.args ?? [], {
      cwd: config.cwd,
      // 默认不把 API keys 等整个父进程环境交给第三方 server。
      // config.env 是用户显式添加的 server 专用值。
      env: {
        ...defaultMcpEnvironment(),
        ...(config.env ?? {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })

    const lines = createInterface({ input: this.child.stdout })
    lines.on('line', (line) => this.handleLine(line))
    this.child.stdin.on('error', (error) => {
      if (this.state !== 'closing' && this.state !== 'closed') {
        this.protocolFailure(error)
      }
    })
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => {
      this.config.onStderr?.(chunk)
    })
    this.child.once('error', (error) => {
      this.protocolFailure(error)
    })
    this.child.once('close', (code, signal) => {
      if (this.state !== 'closing' && this.state !== 'closed') {
        this.rejectPending(new Error(
          `MCP server exited unexpectedly ` +
          `(code=${String(code)}, signal=${String(signal)})`,
        ))
      } else {
        this.rejectPending(
          new Error('MCP server exited while requests were pending'),
        )
      }
      this.state = 'closed'
    })
  }

  async initialize(signal: AbortSignal): Promise<string> {
    const result = await this.request(
      'initialize',
      {
        protocolVersion: CLIENT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: 'byoaa-handwritten-client',
          version: '0.1.0',
        },
      },
      signal,
      false,
    )

    if (
      !isRecord(result) ||
      typeof result.protocolVersion !== 'string'
    ) throw new Error('Invalid initialize result')
    if (!SUPPORTED_PROTOCOL_VERSIONS.has(result.protocolVersion)) {
      throw new Error(
        `Server selected unsupported protocol version: ` +
        result.protocolVersion,
      )
    }
    if (
      !isRecord(result.capabilities) ||
      !isRecord(result.capabilities.tools)
    ) {
      throw new Error('MCP server does not declare Tools capability')
    }
    if (
      !isRecord(result.serverInfo) ||
      typeof result.serverInfo.name !== 'string' ||
      typeof result.serverInfo.version !== 'string'
    ) throw new Error('Invalid MCP serverInfo')

    await this.notify('notifications/initialized')
    this.state = 'connected'
    return result.protocolVersion
  }

  async listTools(signal: AbortSignal): Promise<McpToolDefinition[]> {
    this.assertConnected()
    const tools: McpToolDefinition[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let pages = 0

    while (true) {
      if (pages >= MAX_LIST_PAGES) {
        throw new Error(
          `MCP tools/list exceeded ${MAX_LIST_PAGES} pages`,
        )
      }
      pages += 1
      const result = await this.request(
        'tools/list',
        cursor === undefined ? {} : { cursor },
        signal,
      )
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        throw new Error('Invalid tools/list result')
      }
      tools.push(...result.tools.map(parseTool))

      const nextCursor = result.nextCursor
      if (nextCursor === undefined) break
      if (typeof nextCursor !== 'string') {
        throw new Error('Invalid tools/list nextCursor')
      }
      if (seenCursors.has(nextCursor)) {
        throw new Error(
          `MCP tools/list repeated cursor: ${JSON.stringify(nextCursor)}`,
        )
      }
      seenCursors.add(nextCursor)
      cursor = nextCursor
    }

    return tools
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpToolResult> {
    this.assertConnected()
    return parseToolResult(await this.request(
      'tools/call',
      { name, arguments: args },
      signal,
    ))
  }

  async close(): Promise<void> {
    this.closePromise ??= this.closeInner()
    return await this.closePromise
  }

  private assertConnected(): void {
    if (this.state !== 'connected') {
      throw new Error(`MCP client is not connected (${this.state})`)
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    sendCancellation = true,
  ): Promise<unknown> {
    signal.throwIfAborted()
    if (this.state === 'closing' || this.state === 'closed') {
      throw new Error('MCP client is closed')
    }

    const id = this.nextId++
    const timeoutMs = this.config.requestTimeoutMs ??
      DEFAULT_REQUEST_TIMEOUT_MS

    return await new Promise<unknown>((resolve, reject) => {
      const onAbort = () => {
        if (sendCancellation) {
          void this.notify('notifications/cancelled', {
            requestId: id,
            reason: 'client aborted request',
          }).catch(() => {})
        }
        this.settle(id, signal.reason instanceof Error
          ? signal.reason
          : new Error('MCP request aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        if (sendCancellation) {
          void this.notify('notifications/cancelled', {
            requestId: id,
            reason: `client timeout after ${timeoutMs}ms`,
          }).catch(() => {})
        }
        this.settle(
          id,
          new Error(`MCP request timed out after ${timeoutMs}ms: ${method}`),
        )
      }, timeoutMs)

      this.pending.set(id, {
        resolve,
        reject,
        timer,
        removeAbort: () => {
          signal.removeEventListener('abort', onAbort)
        },
      })

      void this.writeMessage({
        jsonrpc: '2.0', id, method, params,
      }).catch((error) => {
        this.settle(id, error instanceof Error
          ? error
          : new Error(String(error)))
      })
    })
  }

  private async notify(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    await this.writeMessage({
      jsonrpc: '2.0',
      method,
      ...(params === undefined ? {} : { params }),
    })
  }

  private async writeMessage(
    message: Record<string, unknown>,
  ): Promise<void> {
    const line = JSON.stringify(message) + '\n'
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(line, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }

  private handleLine(line: string): void {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (error) {
      this.protocolFailure(new Error(
        `Invalid JSON on MCP stdout: ${errorMessage(error)}`,
      ))
      return
    }
    if (!isRecord(value)) {
      this.protocolFailure(new Error('Invalid MCP message'))
      return
    }
    if (value.jsonrpc !== '2.0') {
      this.protocolFailure(new Error('MCP message must use jsonrpc 2.0'))
      return
    }

    // 当前 client 不实现 server→client requests；不能让它的 id
    // 碰巧 settle 一个同号的 outbound request。
    if (typeof value.method === 'string') {
      this.config.onWarning?.(
        `Ignoring unsupported MCP inbound method: ${value.method}`,
      )
      return
    }
    // 未知通知没有 method 也只告警。
    if (!('id' in value)) {
      this.config.onWarning?.(
        'Ignoring MCP message without id',
      )
      return
    }
    if (typeof value.id !== 'number') {
      this.config.onWarning?.('Ignoring MCP response with non-number id')
      return
    }
    const response = value as JsonRpcResponse
    const pending = this.pending.get(response.id)
    if (!pending) {
      this.config.onWarning?.(
        `Ignoring MCP response for unknown id ${response.id}`,
      )
      return
    }

    if (response.error) {
      if (
        !isRecord(response.error) ||
        typeof response.error.code !== 'number' ||
        typeof response.error.message !== 'string'
      ) {
        this.protocolFailure(
          new Error('Invalid MCP JSON-RPC error response'),
        )
        return
      }
      this.settle(response.id, new McpProtocolError(
        response.error.code,
        response.error.message,
        response.error.data,
      ))
    } else if ('result' in response) {
      this.settle(response.id, undefined, response.result)
    } else {
      this.settle(
        response.id,
        new Error('MCP response has neither result nor error'),
      )
    }
  }

  private settle(
    id: JsonRpcId,
    error?: Error,
    value?: unknown,
  ): void {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    pending.removeAbort()
    if (error) pending.reject(error)
    else pending.resolve(value)
  }

  private rejectPending(error: Error): void {
    for (const id of [...this.pending.keys()]) {
      this.settle(id, error)
    }
  }

  private protocolFailure(error: Error): void {
    this.rejectPending(error)
    if (this.state !== 'closing' && this.state !== 'closed') {
      void this.close().catch((closeError) => {
        this.config.onWarning?.(
          `Failed to close broken MCP server: ${errorMessage(closeError)}`,
        )
      })
    }
  }

  private async closeInner(): Promise<void> {
    if (this.state === 'closed') return
    this.state = 'closing'
    this.rejectPending(new Error('MCP client closed'))

    this.child.stdin.end()
    if (await waitForClose(
      this.child,
      CLOSE_STDIN_GRACE_MS,
      () => this.state === 'closed',
    )) return

    signalProcess(this.child, 'SIGTERM')
    if (await waitForClose(
      this.child,
      CLOSE_TERM_GRACE_MS,
      () => this.state === 'closed',
    )) return

    signalProcess(this.child, 'SIGKILL')
    if (!await waitForClose(
      this.child,
      CLOSE_KILL_GRACE_MS,
      () => this.state === 'closed',
    )) {
      throw new Error('MCP server did not exit after SIGKILL')
    }
  }
}

function signalProcess(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
): void {
  if (child.pid === undefined) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined
    if (code !== 'ESRCH') throw error
  }
}

async function waitForClose(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
  isClosed: () => boolean,
): Promise<boolean> {
  if (isClosed()) return true

  return await new Promise<boolean>((resolve) => {
    let settled = false
    const onClose = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    const finish = (exited: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('close', onClose)
      resolve(exited)
    }
    child.once('close', onClose)
    // close 可能在入口检查与注册 listener 之间发生。
    if (isClosed()) finish(true)
  })
}

export async function connectLegacyMcp(
  config: LegacyMcpConfig,
  signal: AbortSignal,
): Promise<{ client: LegacyMcpClient; protocolVersion: string }> {
  const client = new LegacyMcpClient(config)
  try {
    const protocolVersion = await client.initialize(signal)
    return { client, protocolVersion }
  } catch (error) {
    try {
      await client.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'MCP initialization failed and the server could not be closed',
      )
    }
    throw error
  }
}
