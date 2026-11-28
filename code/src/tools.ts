import Anthropic from '@anthropic-ai/sdk'
import type { ExecutionEnv } from './env.js'
import type { AgentError } from './errors.js'
import {
  formatReadPage,
  readPositiveInteger,
  READ_MAX_LINES,
} from './read-page.js'

export type ToolVisibleResult = {
  content: string
  details?: unknown
} & (
    | { isError: false }
    | { isError: true; error: AgentError }
  )

export type ToolResult = ToolVisibleResult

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
      description: 'Search files recursively with the platform grep command in extended-regexp mode. Returns file paths, line numbers, and matching lines. Use portable POSIX ERE syntax: PCRE constructs and backslash extensions vary by platform and may fail, match differently, or produce no matches. Prefer [0-9], [[:alnum:]_], and [[:space:]] over \\d, \\w, and \\s.',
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
        },
        required: ['pattern', 'path'],
      },
    },
    prepare: prepareGrep,
  },
  {
    definition: {
      name: 'bash',
      description: 'Run a shell command and return its exit code, stdout, and stderr. Each call starts a new shell.',
      input_schema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Shell command to execute. A cd command does not persist into later calls.',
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
      return success(`edited ${filePath}`)
    },
  }
}

export function prepareGrep(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const pattern = stringField(args, 'pattern')
  const searchPath = stringField(args, 'path')

  return {
    execute: async (env, signal) => {
      const result = await env.execFile(
        'grep',
        [
          '-RInE',
          '--exclude-dir=.git',
          '--exclude-dir=node_modules',
          '--',
          pattern,
          searchPath,
        ],
        signal,
      )

      if (result.code === 0) {
        return success(
          result.stdout || result.stderr || 'No matches found.',
        )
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

export function prepareBash(input: unknown): PreparedToolCall {
  const args = asObject(input)
  const command = stringField(args, 'command')

  return {
    approval: {
      scope: { kind: 'bash', command },
      description: `run ${JSON.stringify(command)}`,
    },
    execute: async (env, signal) => {
      const result = await env.exec(command, signal)
      const content = formatCommandResult(
        result.code,
        result.stdout,
        result.stderr,
      )

      return typeof result.code === 'string'
        ? failure('COMMAND_START_FAILED', content)
        : success(content)
    },
  }
}
