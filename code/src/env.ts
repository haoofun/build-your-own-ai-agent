import {
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import {
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

const COMMAND_TIMEOUT_MS = 30_000
const MAX_BUFFER_BYTES = 1024 * 1024
const STDIN_GRACE_MS = 100
const TERM_GRACE_MS = 1_000

export type CommandResult = {
  code: number | string
  stdout: string
  stderr: string
}

export type DirectoryEntry = {
  name: string
  type: 'file' | 'directory' | 'other'
}

export type ExecutionEnv = {
  readonly cwd: string
  absolutePath(path: string): string
  readFile(path: string, signal: AbortSignal): Promise<string>
  writeFile(
    path: string,
    content: string,
    signal: AbortSignal,
  ): Promise<void>
  listFiles(
    path: string,
    signal: AbortSignal,
  ): Promise<DirectoryEntry[]>
  exec(
    command: string,
    signal: AbortSignal,
  ): Promise<CommandResult>
  execFile(
    file: string,
    args: string[],
    signal: AbortSignal,
  ): Promise<CommandResult>
}

type StopReason =
  | 'aborted'
  | 'timeout'
  | 'max_buffer'

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ??
    new DOMException('The operation was aborted', 'AbortError')
}

function killProcessTree(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  const pid = child.pid
  if (pid === undefined) return

  if (process.platform === 'win32') {
    child.kill(signal)
    return
  }

  try {
    process.kill(-pid, signal)
  } catch (error) {
    const code =
      error !== null &&
        typeof error === 'object' &&
        'code' in error
        ? error.code
        : undefined

    if (code !== 'ESRCH') {
      child.kill(signal)
    }
  }
}

async function runChild(cwd: string, processEnv: NodeJS.ProcessEnv, file: string, args: string[], shell: boolean, signal: AbortSignal): Promise<CommandResult> {
  signal.throwIfAborted()

  return await new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(file, args, {
      cwd,
      env: processEnv,
      shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let outputBytes = 0
    let settled = false
    let stopping = false
    let stopReason: StopReason | undefined
    let termTimer: NodeJS.Timeout | undefined
    let killTimer: NodeJS.Timeout | undefined

    const timeoutTimer = setTimeout(() => { stopReason = 'timeout', stopChild() }, COMMAND_TIMEOUT_MS)
    timeoutTimer.unref()

    function cleanup(): void {
      clearTimeout(timeoutTimer)
      if (termTimer) clearTimeout(termTimer)
      if (killTimer) clearTimeout(killTimer)
      signal.removeEventListener('abort', onAbort)
    }

    function finish(result: CommandResult): void {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    function stopChild(): void {
      if (stopping) return
      stopping = true
      child.stdin.end()

      termTimer = setTimeout(() => { killProcessTree(child, 'SIGTERM') }, STDIN_GRACE_MS)
      termTimer.unref()

      killTimer = setTimeout(() => { killProcessTree(child, 'SIGKILL') }, STDIN_GRACE_MS + TERM_GRACE_MS)
      killTimer.unref()
    }

    function onAbort(): void {
      stopReason = 'aborted'
      stopChild()
    }

    function collect(target: 'stdout' | 'stderr', chunk: string): void {
      outputBytes += Buffer.byteLength(chunk, 'utf8')

      if (target === 'stdout') stdout += chunk
      else stderr += chunk

      if (outputBytes > MAX_BUFFER_BYTES && !stopReason) {
        stopReason = 'max_buffer'
        stopChild()
      }
    }

    child.stdin.on('error', () => { })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      collect('stdout', chunk)
    })
    child.stderr.on('data', (chunk: string) => {
      collect('stderr', chunk)
    })

    child.on('error', (error) => {
      finish({
        code: 'spawn_error',
        stdout,
        stderr: stderr || error.message,
      })
    })

    child.on('close', (code, closeSignal) => {
      if (settled) return
      cleanup()

      if (stopReason === 'aborted') {
        settled = true
        reject(abortReason(signal))
        return
      }

      if (stopReason === 'timeout') {
        finish({
          code: 'timeout',
          stdout,
          stderr: stderr ||
            `Command timed out after ${COMMAND_TIMEOUT_MS}ms`,
        })
        return
      }

      if (stopReason === 'max_buffer') {
        finish({
          code: 'max_buffer',
          stdout,
          stderr: stderr ||
            `Command output exceeded ${MAX_BUFFER_BYTES} bytes`,
        })
        return
      }

      finish({
        code: code ?? closeSignal ?? 'unknown',
        stdout,
        stderr,
      })
    })

    signal.addEventListener('abort', onAbort, {
      once: true,
    })
  })
}

export function createNodeEnv(cwd: string | { cwd: string; processEnv: NodeJS.ProcessEnv } = process.cwd()): ExecutionEnv {
  const processEnv = typeof cwd === 'string' ? process.env : cwd.processEnv
  cwd = typeof cwd === 'string' ? cwd : cwd.cwd
  const absoluteCwd = path.resolve(cwd)
  const absolutePath = (filePath: string) => path.resolve(absoluteCwd, filePath)

  return {
    cwd: absoluteCwd,
    absolutePath,
    readFile: async (filePath, signal) =>
      await readFile(absolutePath(filePath), {
        encoding: 'utf8',
        signal,
      }),

    writeFile: async (filePath, content, signal) => {
      await writeFile(absolutePath(filePath), content, {
        encoding: 'utf8',
        signal,
      })
    },

    listFiles: async (directoryPath, signal) => {
      signal.throwIfAborted()
      const entries = await readdir(absolutePath(directoryPath), {
        withFileTypes: true,
      })
      signal.throwIfAborted()

      return entries
        .map((entry): DirectoryEntry => ({
          name: entry.name,
          type: entry.isDirectory()
            ? 'directory'
            : entry.isFile()
              ? 'file'
              : 'other',
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    exec: async (command, signal) => await runChild(absoluteCwd, processEnv, command, [], true, signal),

    execFile: async (file, args, signal) => await runChild(absoluteCwd, processEnv, file, args, false, signal),
  }
}

export const nodeEnv = createNodeEnv()
