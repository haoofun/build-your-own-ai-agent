import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSessionState, appendSessionSnapshot } from '../src/session.js'
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
async function invoke(cwd: string, args: string[], stdin = '') {
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), cli, ...args], {
    cwd, env: { PATH: process.env.PATH, HOME: cwd, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', (c) => stdout += c)
  child.stderr.on('data', (c) => stderr += c)
  child.stdin.end(stdin)
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  return { code, stdout, stderr }
}

test('CLI help and final offline tool assembly work with no credentials', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'byoaa-cli-'))
  try {
    const help = await invoke(cwd, ['--help'])
    assert.equal(help.code, 0)
    for (const word of ['/skill', '/context', '/compact', '/resume', '--prompt']) assert.ok(help.stdout.includes(word))
    await writeFile(path.join(cwd, 'input.txt'), 'BYOAA_OFFLINE_SMOKE_NEEDLE')
    const smoke = await invoke(cwd, ['--offline-smoke'])
    assert.equal(smoke.code, 0, smoke.stderr)
    assert.match(smoke.stdout, /tool_start> read_file/)
    assert.match(smoke.stdout, /BYOAA_OFFLINE_SMOKE_OK/)
    assert.doesNotMatch(smoke.stdout, /\x1b/)
    await writeFile(path.join(cwd, 'input.txt'), 'wrong')
    assert.equal((await invoke(cwd, ['--offline-smoke'])).code, 1)
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

test('piped commands preserve Skills and mode; cross-cwd resume fails without replacing state', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'byoaa-cli-state-'))
  try {
    await writeFile(path.join(cwd, 'review.md'), 'Use evidence.')
    const other = path.join(cwd, '.other', 'session.jsonl')
    await appendSessionSnapshot(other, '/some/other/project', createSessionState())
    const result = await invoke(cwd, ['--no-mcp'], `/skill review.md\n/skill review.md\n/plan\n/context\n/resume ${other}\n/cost\n/exit\n`)
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stderr, /Cross-cwd resume requires/)
    const rows = (await readFile(path.join(cwd, '.byoaa', 'session.jsonl'), 'utf8')).trim().split('\n').map((s) => JSON.parse(s))
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.at(-1).state.skills, ['Use evidence.'])
    assert.equal(rows.at(-1).state.planMode, true)
    assert.equal(rows.at(-1).state.messages.filter((m: {content: unknown}) => JSON.stringify(m.content).includes('Use evidence.')).length, 1)
    assert.match(result.stdout, /usage>/)
  } finally { await rm(cwd, { recursive: true, force: true }) }
})
