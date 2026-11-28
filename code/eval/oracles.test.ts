import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runOracles } from './oracles.js'
import type { StructuredTranscript } from './types.js'
const empty: StructuredTranscript = { prompt: '', messages: [], events: [], approvals: [] }

test('file oracle canonicalizes a symlinked workspace root but rejects a file escaping it', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'byoaa-oracle-'))
  try {
    const alias = path.join(dir, 'alias')
    const workspace = path.join(dir, 'real')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(workspace)
    await symlink(workspace, alias)
    await writeFile(path.join(workspace, 'test.txt'), 'expected')
    await writeFile(path.join(dir, 'outside.txt'), 'secret')
    await symlink(path.join(dir, 'outside.txt'), path.join(workspace, 'escape.txt'))
    const results = await runOracles([
      { type: 'file_state', path: 'test.txt', equals: 'expected' },
      { type: 'file_state', path: 'escape.txt', equals: 'secret' },
    ], { cwd: alias, env: {}, signal: new AbortController().signal, transcript: empty })
    assert.deepEqual(results.map((r) => r.passed), [true, false])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('assistant oracle checks the final answer, not an earlier summary mentioning the needle', async () => {
  const results = await runOracles([{ type: 'transcript', assertion: 'assistant_contains', contains: 'NEEDLE' }], {
    cwd: process.cwd(), env: {}, signal: new AbortController().signal,
    transcript: { ...empty, messages: [{ role: 'assistant', content: 'NEEDLE in history' }, { role: 'assistant', content: [{ type: 'text', text: 'forgot the answer' }] }] },
  })
  assert.equal(results[0]!.passed, false)
})
