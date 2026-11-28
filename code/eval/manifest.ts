import { compactionTrigger, type CompactionConfig } from '../src/compaction.js'
import { createHash } from 'node:crypto'
import {
  lstat,
  readFile,
  readdir,
  realpath,
} from 'node:fs/promises'
import path from 'node:path'
import type {
  EvalConfig,
  OracleSpec,
  TaskManifest,
} from './types.js'

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export class InvalidTaskError extends Error {}

function invalidTask(message: string): never {
  throw new InvalidTaskError(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isOracle(value: unknown): value is OracleSpec {
  if (!isRecord(value) || typeof value.type !== 'string') return false
  if (value.type === 'exit_code') {
    return typeof value.command === 'string' &&
      Array.isArray(value.args) &&
      value.args.every((arg) => typeof arg === 'string') &&
      Number.isInteger(value.expected)
  }
  if (value.type === 'file_state') {
    const assertions = [value.equals, value.contains, value.sha256]
      .filter((item) => typeof item === 'string')
    return typeof value.path === 'string' && assertions.length === 1
  }
  if (value.type === 'transcript') {
    if (value.assertion === 'tool_called') {
      return typeof value.name === 'string' && value.name !== ''
    }
    if (value.assertion === 'assistant_contains') {
      return typeof value.contains === 'string' && value.contains !== ''
    }
    if (value.assertion === 'tool_result_contains') {
      return typeof value.contains === 'string' && value.contains !== '' &&
        (value.name === undefined || typeof value.name === 'string')
    }
    return false
  }
  return false
}

export function parseTaskManifest(value: unknown): TaskManifest {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    typeof value.id !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(value.id) ||
    typeof value.taskVersion !== 'string' ||
    !['long-context', 'multi-step', 'general'].includes(String(value.stratum)) ||
    typeof value.fixture !== 'string' ||
    typeof value.prompt !== 'string' ||
    value.prompt.trim() === '' ||
    !Array.isArray(value.oracles) ||
    value.oracles.length === 0 ||
    !value.oracles.every(isOracle)
  ) {
    invalidTask('Invalid task manifest')
  }
  return value as TaskManifest
}

export function parseEvalConfig(value: unknown): EvalConfig {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    typeof value.name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value.name) ||
    typeof value.model !== 'string' ||
    !Number.isSafeInteger(value.maxTurns) || Number(value.maxTurns) <= 0 ||
    !Number.isSafeInteger(value.maxTokensPerRequest) || Number(value.maxTokensPerRequest) <= 0 ||
    !Number.isSafeInteger(value.timeoutMs) || Number(value.timeoutMs) <= 0 ||
    !Number.isSafeInteger(value.maxSettledTokens) || Number(value.maxSettledTokens) <= 0 ||
    typeof value.temperature !== 'number' || !Number.isFinite(value.temperature) || value.temperature < 0 || value.temperature > 1 ||
    typeof value.maxUsd !== 'number' || !Number.isFinite(value.maxUsd) || value.maxUsd <= 0 ||
    !['allow_all_recorded', 'deny_all'].includes(String(value.approvalPolicy)) ||
    !isRecord(value.features) ||
    typeof value.features.compaction !== 'boolean' ||
    typeof value.features.todo !== 'boolean' ||
    typeof value.pricingSnapshot !== 'string' ||
    !/^eval\/pricing\/[A-Za-z0-9._-]+\.json$/.test(value.pricingSnapshot)
  ) {
    invalidTask('Invalid eval config')
  }
  if (value.compaction !== undefined) {
    if (!isRecord(value.compaction)) invalidTask('Invalid compaction configuration')
    try { compactionTrigger(value.compaction as CompactionConfig) } catch { invalidTask('Invalid compaction configuration') }
  }
  return value as EvalConfig
}

async function hashTree(directory: string): Promise<string> {
  const hash = createHash('sha256')

  async function visit(current: string): Promise<void> {
    const names = (await readdir(current)).sort()
    for (const name of names) {
      const absolute = path.join(current, name)
      const relative = path.relative(directory, absolute).split(path.sep).join('/')
      const stat = await lstat(absolute)
      if (stat.isSymbolicLink()) {
        invalidTask(`Fixture symlink is not allowed: ${relative}`)
      }
      if (stat.isDirectory()) {
        hash.update(`D\0${relative}\0`)
        await visit(absolute)
      } else if (stat.isFile()) {
        hash.update(`F\0${relative}\0`)
        hash.update(await readFile(absolute))
        hash.update('\0')
      }
    }
  }

  await visit(directory)
  return hash.digest('hex')
}

export async function loadTask(options: {
  manifestPath: string
  controlledRoots: string[]
}) {
  let raw: string
  let manifest: TaskManifest
  let fixture: string
  try {
    raw = await readFile(options.manifestPath, 'utf8')
    manifest = parseTaskManifest(JSON.parse(raw))
    fixture = await realpath(
      path.resolve(path.dirname(options.manifestPath), manifest.fixture),
    )
  } catch (error) {
    if (error instanceof InvalidTaskError) throw error
    invalidTask(
      error instanceof Error ? error.message : String(error),
    )
  }
  const roots = (
    await Promise.all(
      options.controlledRoots.map((root) =>
        realpath(root).catch(() => undefined),
      ),
    )
  ).filter((root): root is string => root !== undefined)
  const inside = roots.some((root) => {
    const relative = path.relative(root, fixture)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  })
  if (!inside) invalidTask('Fixture is outside controlled roots')

  return {
    manifest,
    fixture,
    manifestSha256: sha256(raw),
    fixtureSha256: await hashTree(fixture),
  }
}
