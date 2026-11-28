import type Anthropic from '@anthropic-ai/sdk'
import {
  chmod,
  mkdir,
  open,
  readFile,
} from 'node:fs/promises'
import path from 'node:path'
import {
  emptyUsage,
  type Usage,
} from './usage.js'
import { parseSkillList } from './skills.js'
import { toolPairError } from './compaction.js'

export type SessionState = {
  messages: Anthropic.MessageParam[]
  usageTotals: Usage
  todos: Todo[]
  planMode: boolean
  skills: string[]
}

export type Todo = {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type SessionDraft = {
  todos: Todo[]
  planMode: boolean
}

export type SessionSnapshot = {
  cwd: string
  savedAt: number
  state: SessionState
}

export type LoadedSession = {
  snapshot: SessionSnapshot
  warning?: string
}

export function createSessionState(): SessionState {
  return {
    messages: [],
    usageTotals: emptyUsage(),
    todos: [],
    planMode: false,
    skills: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)) return undefined
  const keys = [
    'inputTokens',
    'outputTokens',
    'cacheReadInputTokens',
    'cacheCreationInputTokens',
    'cacheCreation5mInputTokens',
    'cacheCreation1hInputTokens',
  ] as const
  if (!keys.every((key) => isTokenCount(value[key]))) {
    return undefined
  }
  return {
    inputTokens: value.inputTokens as number,
    outputTokens: value.outputTokens as number,
    cacheReadInputTokens:
      value.cacheReadInputTokens as number,
    cacheCreationInputTokens:
      value.cacheCreationInputTokens as number,
    cacheCreation5mInputTokens:
      value.cacheCreation5mInputTokens as number,
    cacheCreation1hInputTokens:
      value.cacheCreation1hInputTokens as number,
  }
}

function isContentBlock(value: unknown, role: 'user' | 'assistant'): boolean {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  if (value.type === 'text') {
    return typeof value.text === 'string'
  }
  if (value.type === 'tool_use') {
    return role === 'assistant' &&
      typeof value.id === 'string' && value.id !== '' &&
      typeof value.name === 'string' && value.name !== '' &&
      isRecord(value.input)
  }
  if (value.type === 'tool_result') {
    return role === 'user' &&
      typeof value.tool_use_id === 'string' &&
      value.tool_use_id !== '' &&
      typeof value.content === 'string' &&
      (
        value.is_error === undefined ||
        typeof value.is_error === 'boolean'
      )
  }
  if (value.type === 'thinking') {
    // signature 是模型签发的凭证。它必须逐字存回：
    // 改一个字符或丢掉它，下一次请求就是 400。
    return role === 'assistant' &&
      typeof value.thinking === 'string' &&
      typeof value.signature === 'string' &&
      value.signature !== ''
  }
  if (value.type === 'redacted_thinking') {
    // data 不透明且加密，只做存在性校验，绝不解析或改写。
    return role === 'assistant' &&
      typeof value.data === 'string' &&
      value.data !== ''
  }

  // 白名单到此为止：本 agent 持久化 text / thinking /
  // redacted_thinking / tool_use / tool_result。
  // 未知 block 不能靠类型断言带进下一次 API 请求。
  return false
}

function isMessage(value: unknown): value is Anthropic.MessageParam {
  if (!isRecord(value)) return false
  if (value.role !== 'user' && value.role !== 'assistant') {
    return false
  }
  return typeof value.content === 'string' ||
    (
      Array.isArray(value.content) &&
      value.content.every((block) =>
        isContentBlock(block, value.role as 'user' | 'assistant'),
      )
    )
}

export function parseTodos(value: unknown): Todo[] | undefined {
  if (!Array.isArray(value) || value.length > 30) return undefined
  const seen = new Set<string>()
  let active = 0
  const todos: Todo[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.content !== 'string' ||
      item.content.trim() === '' || item.content.length > 500 ||
      (item.status !== 'pending' && item.status !== 'in_progress' && item.status !== 'completed') ||
      seen.has(item.content)) return undefined
    seen.add(item.content)
    if (item.status === 'in_progress') active += 1
    todos.push({ content: item.content, status: item.status })
  }
  // The full list must fit inside an ordinary tool result and pinned context.
  return active <= 1 && JSON.stringify(todos).length <= 12_000
    ? todos
    : undefined
}

export function parseSessionState(value: unknown): SessionState | undefined {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    return undefined
  }
  if (!value.messages.every(isMessage)) return undefined
  const usageTotals = parseUsage(value.usageTotals)
  if (!usageTotals) return undefined

  const messages = value.messages as Anthropic.MessageParam[]
  if (toolPairError(messages)) return undefined
  if (typeof value.planMode !== 'boolean') return undefined
  const todos = parseTodos(value.todos)
  // Rebuild the supported state only. Permission memory is process-local.
  const skills = parseSkillList(value.skills)
  return todos && skills ? { messages, usageTotals, todos, planMode: value.planMode, skills } : undefined
}

export function parseSessionSnapshot(value: unknown): SessionSnapshot {
  if (!isRecord(value)) throw new Error('Session snapshot must be an object')
  if ('version' in value) throw new Error('Versioned session snapshots are unsupported')
  if (typeof value.cwd !== 'string' || !path.isAbsolute(value.cwd)) {
    throw new Error('Session snapshot cwd must be absolute')
  }
  if (!isTokenCount(value.savedAt)) {
    throw new Error('Session snapshot savedAt is invalid')
  }
  const state = parseSessionState(value.state)
  if (!state) throw new Error('Session snapshot state is invalid')
  return { cwd: value.cwd, savedAt: value.savedAt, state }
}

export async function appendSessionSnapshot(
  filePath: string,
  cwd: string,
  state: SessionState,
): Promise<void> {
  const parsed = parseSessionState(state)
  if (!parsed) {
    throw new Error('Refusing to save invalid SessionState')
  }
  const snapshot: SessionSnapshot = {
    cwd,
    savedAt: Date.now(),
    state: parsed,
  }
  // 写入前也走读取侧校验，避免生成自己无法恢复的记录。
  parseSessionSnapshot(snapshot)

  const directory = path.dirname(filePath)
  await mkdir(directory, {
    recursive: true,
    mode: 0o700,
  })
  await chmod(directory, 0o700)

  const handle = await open(filePath, 'a+', 0o600)
  try {
    await handle.chmod(0o600)
    const { size } = await handle.stat()
    if (size > 0) {
      const tail = Buffer.alloc(1)
      await handle.read(tail, 0, 1, size - 1)
      if (tail[0] !== 0x0a) {
        // 前一次崩溃留下半行时，先封住那条物理记录，
        // 避免新 JSON 与它粘成同一行。
        await handle.appendFile('\n', 'utf8')
      }
    }
    await handle.appendFile(
      `${JSON.stringify(snapshot)}\n`,
      'utf8',
    )
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// The caller must only replace its in-memory current state with this return
// value. A failed append may already have written bytes, so continuing from
// the old state in the same process would create a forked history.
export async function commitSessionSnapshot(
  filePath: string,
  cwd: string,
  next: SessionState,
): Promise<SessionState> {
  try {
    await appendSessionSnapshot(filePath, cwd, next)
    return next
  } catch (cause) {
    throw new Error(
      'Session save status is unknown; stop before accepting another prompt.',
      { cause },
    )
  }
}

export async function loadSessionSnapshot(filePath: string, cwd: string, options: { allowCwdMismatch?: boolean } = {}): Promise<LoadedSession> {
  if (!path.isAbsolute(cwd)) {
    throw new Error('Current ExecutionEnv cwd must be absolute')
  }
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined
    if (code === 'ENOENT') {
      return {
        snapshot: {
          cwd,
          savedAt: Date.now(),
          state: createSessionState(),
        },
      }
    }
    throw error
  }

  const lines = raw.split('\n')
  let index = lines.length - 1
  while (index >= 0 && lines[index]!.trim() === '') index -= 1
  if (index < 0) {
    throw new Error(`Session file is empty: ${filePath}`)
  }

  let value: unknown
  let warning: string | undefined
  try {
    value = JSON.parse(lines[index]!)
  } catch (error) {
    // 只有没有换行结尾的最后一条物理记录，才符合“append 写到一半”。
    if (raw.endsWith('\n')) throw error
    warning = 'Ignored an incomplete final session record.'
    index -= 1
    while (index >= 0 && lines[index]!.trim() === '') index -= 1
    if (index < 0) {
      throw new Error(
        `Session file has no snapshot before its incomplete tail: ${filePath}`,
      )
    }
    // 上一条不是“另一个候选”；它若不合法就直接失败。
    value = JSON.parse(lines[index]!)
  }

  const snapshot = parseSessionSnapshot(value)
  if (
    snapshot.cwd !== cwd &&
    options.allowCwdMismatch !== true
  ) {
    throw new Error(
      `Session cwd mismatch: saved=${snapshot.cwd} current=${cwd}`,
    )
  }
  return { snapshot, ...(warning ? { warning } : {}) }
}
