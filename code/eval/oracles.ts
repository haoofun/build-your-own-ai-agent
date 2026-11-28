import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { createNodeEnv } from '../src/env.js'
import type {
  OracleResult,
  OracleSpec,
  StructuredTranscript,
} from './types.js'

function commandExit(options: {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
}): Promise<number> {
  return createNodeEnv({ cwd: options.cwd, processEnv: options.env })
    .execFile(options.command, options.args, options.signal)
    .then((result) => {
      if (typeof result.code !== 'number') throw new Error(`Oracle command failed to execute: ${result.code}`)
      return result.code
    })
}

function assistantText(transcript: StructuredTranscript): string {
  const message = [...transcript.messages].reverse().find((m) => m.role === 'assistant')
  if (!message) return ''
  return typeof message.content === 'string' ? message.content : message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n')
}

async function runOracle(
  spec: OracleSpec,
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    signal: AbortSignal
    transcript: StructuredTranscript
  },
): Promise<OracleResult> {
  if (spec.type === 'exit_code') {
    const actual = await commandExit({ ...spec, ...options })
    return {
      spec,
      passed: actual === spec.expected,
      actual: String(actual),
    }
  }

  if (spec.type === 'file_state') {
    const absolute = path.resolve(options.cwd, spec.path)
    const relative = path.relative(options.cwd, absolute)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return { spec, passed: false, actual: 'path escaped workspace' }
    }
    const resolved = await realpath(absolute).catch(() => undefined)
    const canonicalRoot = await realpath(options.cwd)
    if (!resolved || !resolved.startsWith(`${canonicalRoot}${path.sep}`)) return { spec, passed: false, actual: 'file missing or escaped workspace' }
    const content = await readFile(resolved, 'utf8').catch(() => undefined)
    if (content === undefined) {
      return { spec, passed: false, actual: 'file missing' }
    }
    if (spec.equals !== undefined) {
      return { spec, passed: content === spec.equals, actual: content }
    }
    if (spec.contains !== undefined) {
      return { spec, passed: content.includes(spec.contains), actual: content }
    }
    const digest = createHash('sha256').update(content).digest('hex')
    return { spec, passed: digest === spec.sha256, actual: digest }
  }

  if (spec.assertion === 'tool_called') {
    const names = options.transcript.events.flatMap((event) =>
      event.type === 'tool_start' ? [event.name] : [],
    )
    return {
      spec,
      passed: spec.name !== undefined && names.includes(spec.name),
      actual: names.join(','),
    }
  }

  if (spec.assertion === 'tool_result_contains') {
    const results = options.transcript.events.flatMap((event) =>
      event.type === 'tool_end' &&
      (spec.name === undefined || event.name === spec.name)
        ? [event.content]
        : [],
    )
    return {
      spec,
      passed: spec.contains !== undefined &&
        results.some((value) => value.includes(spec.contains!)),
      actual: results.join('\n'),
    }
  }

  const text = assistantText(options.transcript)
  return {
    spec,
    passed: spec.contains !== undefined && text.includes(spec.contains),
    actual: text,
  }
}

export async function runOracles(
  specs: OracleSpec[],
  options: Parameters<typeof runOracle>[1],
): Promise<OracleResult[]> {
  const results: OracleResult[] = []
  for (const spec of specs) results.push(await runOracle(spec, options))
  return results
}
