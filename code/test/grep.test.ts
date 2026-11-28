import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createNodeEnv, type ExecutionEnv } from '../src/env.js'
import { prepareGrep, tools } from '../src/tools.js'

function grepEnv(code: number, stderr = ''): ExecutionEnv {
  return {
    cwd: '/workspace/demo',
    absolutePath: (path) => `/workspace/demo/${path}`,
    readFile: async () => '',
    writeFile: async () => {},
    listFiles: async () => [],
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    execFile: async () => ({ code, stdout: '', stderr }),
  }
}

test('grep advertises a portable ERE contract', () => {
  const definition = tools.find(
    (tool) => tool.definition.name === 'grep',
  )!.definition

  assert.match(definition.description ?? '', /portable POSIX ERE/)
  assert.match(definition.description ?? '', /vary by platform/)
})

test('grep distinguishes no match from a rejected pattern', async () => {
  const noMatch = await prepareGrep({
    pattern: '\\d+',
    path: '.',
  }).execute(
    grepEnv(1),
    new AbortController().signal,
  )
  assert.equal(noMatch.isError, false)
  assert.match(noMatch.content, /rewrite it as portable POSIX ERE/)

  const rejected = await prepareGrep({
    pattern: 'foo(?=bar)',
    path: '.',
  }).execute(
    grepEnv(2, 'repetition-operator operand invalid'),
    new AbortController().signal,
  )
  assert.equal(rejected.isError, true)
  assert.match(rejected.content, /repetition-operator operand invalid/)
})

test('grep keeps file and line references and limits matches across files', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'byoaa-grep-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(path.join(cwd, 'a.txt'), 'match first\nmatch second\n')
  await writeFile(path.join(cwd, 'b.txt'), 'match third\nmatch fourth\n')
  const env = createNodeEnv(cwd)
  const signal = new AbortController().signal
  const single = await prepareGrep({ pattern: 'first', path: 'a.txt' }).execute(env, signal)
  assert.equal(single.content, 'a.txt:1:match first')

  const limited = await prepareGrep({ pattern: 'match', path: '.', max_matches: 3 }).execute(env, signal)
  assert.equal(limited.isError, false)
  assert.equal(limited.content.split('\n').filter((line) => /\.txt:\d:match/.test(line)).length, 3)
  assert.match(limited.content, /More matches omitted/)
  assert.throws(() => prepareGrep({ pattern: 'match', path: '.', max_matches: 101 }), /max_matches/)
})

test('grep fits long matching lines and an omission notice within the output budget', async () => {
  const stdout = Array.from({ length: 30 }, (_, i) => `source.ts:${i + 1}:${'x'.repeat(800)}`).join('\n')
  const env: ExecutionEnv = { ...grepEnv(0), execFile: async () => ({ code: 0, stdout, stderr: '' }) }
  const result = await prepareGrep({ pattern: 'x', path: 'source.ts' }).execute(env, new AbortController().signal)
  assert.ok(result.content.length <= 8_000)
  assert.match(result.content, /^source.ts:1:/)
  assert.match(result.content, /match clipped; use read_file/)
  assert.match(result.content, /More matches omitted/)
})
