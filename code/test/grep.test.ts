import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExecutionEnv } from '../src/env.js'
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
