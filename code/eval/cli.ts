import Anthropic from '@anthropic-ai/sdk'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createAnthropicCountInputTokens,
} from '../src/model.js'
import { createRuntime } from './runtime.js'
import { parseEvalConfig } from './manifest.js'
import { runAttempt } from './run-attempt.js'
import type { AttemptRecord } from './types.js'

const execFileAsync = promisify(execFile)
const projectRoot = process.cwd()

function argument(name: string): string {
  const index = process.argv.indexOf(name)
  const value = process.argv[index + 1]
  if (index < 0 || value === undefined) {
    throw new Error(`Missing ${name}`)
  }
  return value
}

function ascii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const configPath = path.resolve(projectRoot, argument('--config'))
const configRaw = await readFile(configPath, 'utf8')
const config = parseEvalConfig(JSON.parse(configRaw))
if (!process.env.ANTHROPIC_API_KEY) {
  throw new Error('ANTHROPIC_API_KEY is required for eval')
}

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  maxRetries: 0,
})
const runtime = createRuntime(config)
const taskDirectory = path.join(projectRoot, 'eval', 'tasks')
const manifests = (await readdir(taskDirectory))
  .filter((name) => name.endsWith('.json'))
  .sort(ascii)
  .map((name) => path.join(taskDirectory, name))
if (manifests.length === 0) throw new Error('No eval task manifests found')
const manifestRecords = manifests.map((file) => path.relative(projectRoot, file))

const { stdout } = await execFileAsync('git', ['rev-parse', '--short=12', 'HEAD'], {
  cwd: projectRoot,
})
const stamp = new Date().toISOString().replace(/[-:.]/g, '')
const runId = `${stamp}-${stdout.trim()}-${config.name}`
const outputDirectory = path.join(projectRoot, 'eval', 'runs', runId)
await mkdir(path.dirname(outputDirectory), { recursive: true })
await mkdir(outputDirectory, { recursive: false })

const outer = new AbortController()
process.once('SIGINT', () => outer.abort(new Error('Eval cancelled')))
const records: AttemptRecord[] = []
await writeFile(
  path.join(outputDirectory, 'run.json'),
  `${JSON.stringify({ schemaVersion: 1, runId, status: 'running', manifests: manifestRecords }, null, 2)}\n`,
)

let runError: unknown
try {
  for (const [index, manifestPath] of manifests.entries()) {
    const record = await runAttempt({
      projectRoot,
      manifestPath,
      config,
      configRaw,
      attemptId: `${path.basename(manifestPath, '.json')}--${String(index + 1).padStart(3, '0')}`,
      outputDirectory,
      signal: outer.signal,
      dependencies: runtime.dependencies,
    })
    records.push(record)
    if (outer.signal.aborted) break
  }
} catch (error) {
  runError = error
}

await writeFile(
  path.join(outputDirectory, 'run.json'),
  `${JSON.stringify({
    schemaVersion: 1,
    runId,
    status: runError
      ? 'infra_error'
      : outer.signal.aborted
        ? 'aborted'
        : 'complete',
    config,
    manifests: manifestRecords,
    attempts: records.map((record) => ({
      attemptId: record.attemptId,
      status: record.status,
    })),
    ...(runError ? {
      error: runError instanceof Error ? runError.stack ?? runError.message : String(runError),
    } : {}),
  }, null, 2)}\n`,
)
if (runError) throw runError
