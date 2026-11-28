import Anthropic from '@anthropic-ai/sdk'
import { truncateToolResult } from './context.js'
import type { ExecutionEnv } from './env.js'
import type { AgentError } from './errors.js'
import type { CoreAgentEvent } from './agent.js'
import type { Usage } from './usage.js'
import {
  formatReadPage,
  readPositiveInteger,
  READ_MAX_LINES,
} from './read-page.js'

const DEFAULT_GREP_MATCHES = 30
const MAX_GREP_MATCHES = 100
const MAX_GREP_RESULT_CHARS = 8_000
const MAX_GREP_LINE_CHARS = 500
const BASH_STDOUT_CHARS = 4_000
const BASH_STDERR_CHARS = 2_000

export type ToolVisibleResult = {
  content: string
  details?: unknown
} & (
    | { isError: false }
    | { isError: true; error: AgentError }
  )

export type ToolResult = ToolVisibleResult & { usageDelta?: Usage }

export type ToolExecutionContext = {
  id: string
  emitChildEvent(event: CoreAgentEvent): void
}

export type ApprovalScope =
  | { kind: 'path'; path: string }
  | { kind: 'bash'; command: string }
  | { kind: 'mcp'; server: string; tool: string }

export type ApprovalRequest = Readonly<{
  scope: ApprovalScope
  description: string
}>

export type PreparedToolCall = {
  approval?: ApprovalRequest
  execute(
    env: ExecutionEnv,
    signal: AbortSignal,
    context?: ToolExecutionContext,
  ): ToolResult | Promise<ToolResult>
}

export type Tool = {
  definition: Anthropic.Tool
  prepare(input: unknown): PreparedToolCall
}

export const tools: Tool[] = [
  {
    definition: {
      name: 'get_current_time',
      description: 'Get the current date and time in an IANA time zone.',
      input_schema: {
        type: 'object',
        properties: {
          time_zone: {
            type: 'string',
            description: 'IANA time zone, for example Asia/Shanghai.',
          },
        },
        required: ['time_zone'],
      },
    },
    prepare: prepareCurrentTime,
  },
  {
    definition: {
      name: 'read_file',
      description: 'Read a numbered page of a UTF-8 text file. Use offset/limit to inspect a range; follow the returned continuation offset. Line numbers and truncation notices are not file content: omit them from edit_file.old_string. Very long lines are incomplete.',
      input_schema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path relative to the working directory.',
          },
          offset: {
            type: 'integer',
            minimum: 1,
            description: '1-based starting line; default 1.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            description: 'Maximum requested lines; capped at 2000 and the page character budget.',
          },
        },
        required: ['path'],
      },
    },
    prepare: prepareReadFile,
  },
  {
    definition: {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file.',
      input_schema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path to the file, relative to the current working directory.',
          },
          content: {
            type: 'string',
            description: 'The complete content to write.',
          },
        },
        required: ['path', 'content'],
      },
    },
    prepare: prepareWriteFile,
  },
  {
    definition: {
      name: 'list_files',
      description: 'List the direct children of one directory. This tool does not recurse into subdirectories.',
      input_schema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path relative to the current working directory, for example "src" or ".".',
          },
        },
        required: ['path'],
      },
    },
    prepare: prepareListFiles,
  },
  {
    definition: {
      name: 'edit_file',
      description: 'Replace one exact, unique string in a UTF-8 text file.',
      input_schema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path to the file to edit.',
          },
          old_string: {
            type: 'string',
            description: 'Exact text to replace. It must appear exactly once, including whitespace.',
          },
          new_string: {
            type: 'string',
            description: 'Replacement text.',
          },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
    prepare: prepareEditFile,
  },
  {
    definition: {
      name: 'grep',
      description: 'Find matching lines with file paths and line numbers. Start with a narrow file or directory and use read_file to inspect surrounding code. Output is limited. Use portable POSIX ERE syntax: PCRE constructs and backslash extensions vary by platform and may fail, match differently, or produce no matches. Prefer [0-9], [[:alnum:]_], and [[:space:]] over \\d, \\w, and \\s.',
      input_schema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Portable POSIX extended regular expression (ERE) to search for.',
          },
          path: {
            type: 'string',
            description: 'File or directory to search.',
          },
          max_matches: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_GREP_MATCHES,
            description: `Maximum matches to show. Default ${DEFAULT_GREP_MATCHES}; the output may stop earlier at the character limit.`,
          },
        },
        required: ['pattern', 'path'],
      },
    },
    prepare: prepareGrep,
  },
  {
    definition: {
      name: 'bash',
      description: 'Run a shell command and return its exit code and bounded stdout/stderr previews. Use focused commands and tests. Set log_path before running a noisy command to save combined output for later inspection with read_file or a focused shell command. Each call starts a new shell.',
      input_schema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Shell command to execute. A cd command does not persist into later calls.',
          },
          log_path: {
            type: 'string',
            description: 'Optional path to a new file for combined stdout and stderr. Use a fresh temporary path outside the repository. An existing file causes the call to fail before running the command.',
          },
        },
        required: ['command'],
      },
    },
    prepare: prepareBash,
  },
]

type ToolInput = Record<string, unknown>

function asObject(input: unknown): ToolInput {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    throw new Error('tool input must be an object')
  }

  return input as ToolInput
}

function stringField(input: ToolInput, key: string): string {
  const value = input[key]

  if (typeof value !== 'string') {
    throw new Error(`${key} must be a string`)
  }

  return value
}

function formatCommandResult(code: number | string, stdout: string, stderr: string): string {
  return [
    `exit code: ${code}`, '',
    'stdout:', stdout || '(empty)', '',
    'stderr:', stderr || '(empty)',
  ].join('\n')
}

function success(content: string, details?: unknown): ToolResult {
  return {
    content,
    isError: false,
    ...(details === undefined ? {} : { details }),
  }
}

function failure(code: string, content: string): ToolResult {
  return {
    content,
    isError: true,
    error: { code, message: content },
  }
}

export function prepareCurrentTime(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const timeZone = stringField(args, 'time_zone')

  return {
    execute: () => success(
      new Intl.DateTimeFormat('zh-CN', {
        dateStyle: 'full',
        timeStyle: 'long',
        timeZone,
      }).format(new Date()),
    ),
  }
}

const MAX_LIST_FILES_ENTRIES = 200

export function prepareListFiles(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const directoryPath = stringField(args, 'path')

  return {
    execute: async (env, signal) => {
      const entries = await env.listFiles(
        directoryPath,
        signal,
      )

      if (entries.length === 0) {
        return success(`${directoryPath}: empty directory`)
      }

      const visible = entries.slice(
        0,
        MAX_LIST_FILES_ENTRIES,
      )
      const lines = visible.map((entry) =>
        entry.type === 'directory'
          ? `${entry.name}/`
          : entry.name,
      )
      const omitted = entries.length - visible.length

      if (omitted > 0) {
        lines.push(`[${omitted} more entries omitted]`)
      }

      return success(lines.join('\n'))
    },
  }
}

export function prepareReadFile(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const filePath = stringField(args, 'path')
  const offset = readPositiveInteger(
    args.offset,
    1,
    'offset',
  )
  const limit = Math.min(
    readPositiveInteger(
      args.limit,
      READ_MAX_LINES,
      'limit',
    ),
    READ_MAX_LINES,
  )

  return {
    execute: async (env, signal) => success(
      formatReadPage(
        await env.readFile(filePath, signal),
        offset,
        limit,
      ),
    ),
  }
}

export function prepareWriteFile(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const filePath = stringField(args, 'path')
  const content = stringField(args, 'content')

  return {
    approval: {
      scope: { kind: 'path', path: filePath },
      description: `write ${filePath}`,
    },
    execute: async (env, signal) => {
      await env.writeFile(filePath, content, signal)
      return success(
        `wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${filePath}`,
      )
    },
  }
}

export function prepareEditFile(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const filePath = stringField(args, 'path')
  const oldString = stringField(args, 'old_string')
  const newString = stringField(args, 'new_string')

  if (oldString === '') {
    throw new Error('old_string must not be empty')
  }

  if (oldString === newString) {
    throw new Error(
      'old_string and new_string must be different',
    )
  }

  return {
    approval: {
      scope: { kind: 'path', path: filePath },
      description: `edit ${filePath}`,
    },
    execute: async (env, signal) => {
      const content = await env.readFile(filePath, signal)
      const count = content.split(oldString).length - 1

      if (count === 0) {
        return failure(
          'EDIT_TARGET_NOT_FOUND',
          `old_string was not found in ${filePath}; read the file again`,
        )
      }

      if (count > 1) {
        return failure(
          'EDIT_TARGET_AMBIGUOUS',
          `old_string appears ${count} times in ${filePath}; include more surrounding text`,
        )
      }

      const next = content.replace(
        oldString,
        () => newString,
      )
      await env.writeFile(filePath, next, signal)
      const preview = `--- ${filePath} (replacement preview)\n+++ ${filePath}\n` +
        oldString.split('\n').map((line) => `-${line}`).join('\n') + '\n' +
        newString.split('\n').map((line) => `+${line}`).join('\n')
      return success(`edited ${filePath}`, { diff: preview.length > 8000 ? preview.slice(0, 8000) + '\n[preview truncated]' : preview })
    },
  }
}

export function prepareGrep(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const pattern = stringField(args, 'pattern')
  const searchPath = stringField(args, 'path')
  const maxMatches = readPositiveInteger(args.max_matches, DEFAULT_GREP_MATCHES, 'max_matches')
  if (maxMatches > MAX_GREP_MATCHES) {
    throw new Error(`max_matches must be at most ${MAX_GREP_MATCHES}`)
  }

  return {
    execute: async (env, signal) => {
      const result = await env.execFile(
        'grep',
        [
          '-RInHE',
          '-m', String(maxMatches + 1),
          '--exclude-dir=.git',
          '--exclude-dir=node_modules',
          '--',
          pattern,
          searchPath,
        ],
        signal,
      )

      if (result.code === 0) {
        return success(result.stdout
          ? formatGrepMatches(result.stdout, maxMatches)
          : result.stderr || 'No matches found.')
      }

      if (result.code === 1) {
        return success(
          `No matches found for ${JSON.stringify(pattern)} in ${searchPath}.\n` +
          'The search uses the platform grep in extended-regexp mode. If the pattern used PCRE-only or non-portable syntax, rewrite it as portable POSIX ERE before concluding the text is absent.',
        )
      }

      return failure(
        'GREP_EXECUTION_FAILED',
        formatCommandResult(
          result.code,
          result.stdout,
          result.stderr,
        ),
      )
    },
  }
}

function formatGrepMatches(stdout: string, maxMatches: number): string {
  const moreMatches = '\n[More matches omitted. Narrow path/pattern or raise max_matches; use read_file for context.]'
  const lines = stdout.replace(/\n$/, '').split('\n')
  const output: string[] = []
  let chars = 0
  for (const line of lines.slice(0, maxMatches)) {
    const preview = line.length <= MAX_GREP_LINE_CHARS
      ? line
      : line.slice(0, MAX_GREP_LINE_CHARS).replace(/[\uD800-\uDBFF]$/u, '') + ' [match clipped; use read_file]'
    if (chars + preview.length + 1 + moreMatches.length > MAX_GREP_RESULT_CHARS) break
    output.push(preview)
    chars += preview.length + 1
  }
  return output.join('\n') + (output.length < lines.length ? moreMatches : '')
}

function bashPreview(output: string, maxChars: number, failed: boolean): string {
  if (output.length <= maxChars) return output
  const diagnosticLines = failed ? output.split('\n').filter((line) =>
    /^\s*(FAILED\s|FAIL:|ERROR\b|Error:|\w+Error:)/.test(line),
  ).slice(-4).map((line) => line.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/u, '')) : []
  const diagnostics = diagnosticLines.length
    ? '\n\nReported failures:\n' + diagnosticLines.join('\n')
    : ''
  return truncateToolResult(output, maxChars - diagnostics.length) + diagnostics
}

function commandWithLog(command: string, logPath: string): string {
  const quotedPath = "'" + logPath.replace(/'/g, "'\\''") + "'"
  return `if [ -e ${quotedPath} ] || [ -L ${quotedPath} ]; then
  printf 'Log path already exists: %s\\n' ${quotedPath} >&2
  exit 1
fi
set -C
byoaa_umask=$(umask)
umask 077
{
  set +C
  umask "$byoaa_umask"
  (
${command}
  ) >&3 2>&3
  byoaa_status=$?
  printf 'Full output: %s\\n' ${quotedPath}
  tail -c ${BASH_STDOUT_CHARS - 300} < ${quotedPath}
  exit "$byoaa_status"
} 3> ${quotedPath}`
}

export function prepareBash(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const command = stringField(args, 'command')
  const logPath = args.log_path === undefined ? undefined : stringField(args, 'log_path')
  if (logPath === '') throw new Error('log_path must not be empty')
  const effectiveCommand = logPath === undefined ? command : commandWithLog(command, logPath)

  return {
    approval: {
      scope: { kind: 'bash', command: effectiveCommand },
      description: logPath === undefined ? `run ${JSON.stringify(command)}`
        : `run ${JSON.stringify(command)} and save combined output to new file ${JSON.stringify(logPath)}`,
    },
    execute: async (env, signal) => {
      const result = await env.exec(effectiveCommand, signal)
      const content = formatCommandResult(
        result.code,
        bashPreview(result.stdout, BASH_STDOUT_CHARS, result.code !== 0),
        bashPreview(result.stderr, BASH_STDERR_CHARS, result.code !== 0),
      )

      return typeof result.code === 'string'
        ? failure('COMMAND_START_FAILED', content)
        : success(content)
    },
  }
}
