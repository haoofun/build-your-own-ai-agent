import assert from 'node:assert/strict'
import test from 'node:test'
import { PassThrough, Writable } from 'node:stream'
import { createTerminalInput, InputClosedError } from '../src/terminal-input.js'
import { applyTerminalApproval } from '../src/terminal-approval.js'
import { createNodeEnv } from '../src/env.js'

const sink = () => new Writable({ write(_c, _e, cb) { cb() } })

test('terminal input queues piped tasks across in-flight work and EOF', async () => {
  const stream = new PassThrough()
  const input = createTerminalInput(stream, sink(), false)
  stream.end('first\nsecond\n/exit\n')
  assert.equal(await input.question(''), 'first')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await input.question(''), 'second')
  assert.equal(await input.question(''), '/exit')
  await assert.rejects(input.question(''), InputClosedError)
})

test('aborting a terminal read does not consume the following prompt', async () => {
  const stream = new PassThrough()
  const input = createTerminalInput(stream, sink(), false)
  const controller = new AbortController()
  const waiting = input.question('', { signal: controller.signal })
  controller.abort(new Error('cancelled'))
  await assert.rejects(waiting, /cancelled/)
  stream.write('next\n')
  assert.equal(await input.question(''), 'next')
  input.close()
})

test('non-interactive approval denies without reading; broken interactive input fails closed', async () => {
  const context = { id: '1', name: 'bash', input: {}, approval: { scope: { kind: 'bash' as const, command: 'touch x' }, description: 'touch x' } }
  const records: import('../src/terminal-approval.js').ApprovalRecord[] = []
  let reads = 0
  const options = { env: createNodeEnv(), rl: { question: async () => { reads++; throw new Error('closed') } }, stderr: sink(), allowedForSession: new Set<string>(), records }
  assert.equal((await applyTerminalApproval(context, new AbortController().signal, { ...options, stdinIsTTY: false })).action, 'block')
  assert.equal(reads, 0)
  assert.equal((await applyTerminalApproval(context, new AbortController().signal, { ...options, stdinIsTTY: true })).action, 'block')
  assert.equal(records[1]?.source, 'input_error')
})
