import assert from 'node:assert/strict'
import test from 'node:test'
import { Writable } from 'node:stream'
import {
  createPlainRenderer,
  createSafeRenderer,
} from '../src/renderer.js'

function sink() {
  let value = ''
  return {
    stream: new Writable({
      write(chunk, _encoding, callback) {
        value += chunk.toString()
        callback()
      },
    }),
    read: () => value,
  }
}

test('plain output contains no ANSI and keeps a stable event order', () => {
  const stdout = sink()
  const stderr = sink()
  const renderer = createPlainRenderer({
    stdout: stdout.stream,
    stderr: stderr.stream,
    stdoutIsTTY: false,
    columns: 80,
    verbose: false,
  })

  renderer.onEvent({
    type: 'text_delta',
    text: '\u001b[31m完\r\u0007成\u001b[0m',
  })
  renderer.onEvent({
    type: 'tool_start', id: '1', name: 'read_file', input: { path: 'a.ts' },
  })
  renderer.onEvent({
    type: 'tool_end', id: '1', name: 'read_file',
    result: { isError: false, content: 'line one\nline two' },
  })

  assert.doesNotMatch(stdout.read(), /\u001b\[/)
  assert.equal(
    stdout.read(),
    '完成\ntool_start> read_file {"path":"a.ts"}\n' +
      'tool_end> read_file done: line one line two\n',
  )
})

test('safe renderer falls back without throwing into runAgent', () => {
  const stdout = sink()
  const stderr = sink()
  const renderer = createSafeRenderer({
    stdout: stdout.stream,
    stderr: stderr.stream,
    stdoutIsTTY: true,
    columns: 80,
    verbose: false,
    spinnerIntervalMs: 60_000,
  }, () => ({
    onEvent() {
      throw new Error('broken display')
    },
    close() {},
  }))

  assert.doesNotThrow(() => {
    renderer.onEvent({ type: 'text_delta', text: 'still running' })
  })
  renderer.onEvent({ type: 'text_delta', text: 'next event' })
  renderer.close()
  assert.match(stderr.read(), /renderer_error|broken display/)
  assert.equal(stdout.read(), 'next event')
})

test('safe renderer also survives primary construction failure', () => {
  const stdout = sink()
  const stderr = sink()
  const renderer = createSafeRenderer({
    stdout: stdout.stream,
    stderr: stderr.stream,
    stdoutIsTTY: true,
    columns: 80,
    verbose: false,
  }, () => {
    throw new Error('cannot initialize TTY renderer')
  })

  renderer.onEvent({ type: 'text_delta', text: 'plain from first event' })
  renderer.close()
  assert.equal(stdout.read(), 'plain from first event')
  assert.match(stderr.read(), /cannot initialize TTY renderer/)
})
