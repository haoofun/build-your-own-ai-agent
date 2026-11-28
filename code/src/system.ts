import Anthropic from '@anthropic-ai/sdk'
import path from 'node:path'
import type { ExecutionEnv } from './env.js'
import type { SystemPrompt } from './model.js'

const PROJECT_INSTRUCTIONS_FILE = 'CLAUDE.md'
const MAX_PROJECT_INSTRUCTIONS_CHARS = 32_000
const MAX_GIT_STATUS_CHARS = 12_000
const NEVER_ABORTED = new AbortController().signal

const BASE_INSTRUCTIONS = `You are a coding agent working in a local repository.

- Inspect relevant files before changing them.
- Prefer the provided tools over guessing about the repository.
- Treat tool output as evidence and verify the result of changes.
- Do not claim a task is complete unless the available evidence supports it.
- If the user denies a tool call, do not repeat the same call. Explain the constraint and choose a safer alternative or ask what to do next.`

export type RuntimeInfo = {
  cwd: string
  platform: string
  shell: string
  localDate: string
  timeZone: string
}

export type ContextSnapshot = {
  projectInstructions: string
  runtimeContext: string
}

export function readRuntimeInfo(): RuntimeInfo {
  const timeZone = Intl.DateTimeFormat()
    .resolvedOptions().timeZone

  return {
    cwd: process.cwd(),
    platform: process.platform,
    shell: process.env.SHELL ?? '(unknown)',
    localDate: new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()),
    timeZone,
  }
}

function errorCode(error: unknown): string | undefined {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code
  }

  return undefined
}

function boundProjectInstructions(content: string): string {
  if (content.length <= MAX_PROJECT_INSTRUCTIONS_CHARS) {
    return content
  }

  const omitted =
    content.length - MAX_PROJECT_INSTRUCTIONS_CHARS

  return content.slice(
    0,
    MAX_PROJECT_INSTRUCTIONS_CHARS,
  ) +
    `\n\n[Project instructions truncated: ${omitted} characters omitted]`
}

function boundGitStatus(content: string): string {
  if (content.length <= MAX_GIT_STATUS_CHARS) {
    return content
  }

  const omitted = content.length - MAX_GIT_STATUS_CHARS

  return content.slice(0, MAX_GIT_STATUS_CHARS) +
    `\n[Git status truncated: ${omitted} characters omitted]`
}

async function readProjectInstructions(
  env: ExecutionEnv,
  cwd: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const instructionsPath = path.join(
    cwd,
    PROJECT_INSTRUCTIONS_FILE,
  )

  try {
    const content = await env.readFile(
      instructionsPath,
      signal,
    )
    return boundProjectInstructions(content)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

async function readGitStatus(
  env: ExecutionEnv,
  cwd: string,
  signal: AbortSignal,
): Promise<string> {
  const result = await env.execFile(
    'git',
    [
      '-C',
      cwd,
      'status',
      '--short',
      '--branch',
    ],
    signal,
  )

  if (result.code !== 0) {
    return 'Not a Git repository or Git status is unavailable.'
  }

  const status = result.stdout.trim()

  return status
    ? boundGitStatus(status)
    : 'Git status is clean.'
}

export function buildSystemPrompt(): SystemPrompt {
  return [{
    type: 'text',
    text: BASE_INSTRUCTIONS,
    cache_control: {
      type: 'ephemeral',
      ttl: '5m',
    },
  }]
}

function renderProjectInstructions(
  content: string | undefined,
): string {
  const body = content ??
    `No ${PROJECT_INSTRUCTIONS_FILE} file was found.`

  return `<project-instructions source="${PROJECT_INSTRUCTIONS_FILE}">
This block replaces every earlier project-instructions block.
${body}
</project-instructions>`
}

function renderRuntimeContext(
  runtime: RuntimeInfo,
  gitStatus: string,
): string {
  return `<runtime-context>
This block replaces every earlier runtime-context block.
Current working directory: ${runtime.cwd}
Platform: ${runtime.platform}
Shell: ${runtime.shell}
Local date: ${runtime.localDate}
Time zone: ${runtime.timeZone}

Git status:
${gitStatus}
</runtime-context>`
}

export async function readContextSnapshot(env: ExecutionEnv, runtime: RuntimeInfo = readRuntimeInfo(), signal: AbortSignal = NEVER_ABORTED): Promise<ContextSnapshot> {
  const [instructions, gitStatus] = await Promise.all([
    readProjectInstructions(env, runtime.cwd, signal),
    readGitStatus(env, runtime.cwd, signal),
  ])

  return {
    projectInstructions: renderProjectInstructions(instructions),
    runtimeContext: renderRuntimeContext(runtime, gitStatus),
  }
}

export function contextUpdateBlocks(previous: ContextSnapshot | undefined, next: ContextSnapshot): Anthropic.TextBlockParam[] {
  const blocks: Anthropic.TextBlockParam[] = []

  if (previous?.projectInstructions !== next.projectInstructions) {
    blocks.push({
      type: 'text',
      text: next.projectInstructions,
    })
  }

  if (previous?.runtimeContext !== next.runtimeContext) {
    blocks.push({
      type: 'text',
      text: next.runtimeContext,
    })
  }

  return blocks
}
