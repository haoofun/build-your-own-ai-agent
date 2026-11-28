import { Writable } from 'node:stream'
import { mkdir, writeFile } from 'node:fs/promises'
import { createTtyRenderer } from '../src/renderer.js'
import { emptyUsage } from '../src/usage.js'
const started = performance.now()
const events: unknown[] = []
const stream = new Writable({ write(chunk, _encoding, cb) {
  const text = chunk.toString()
  process.stdout.write(text)
  events.push([(performance.now() - started) / 1000, 'o', text])
  cb()
} })
const renderer = createTtyRenderer({ stdout: stream, stderr: stream, stdoutIsTTY: true, columns: 80, verbose: false })
const pause = () => new Promise((resolve) => setTimeout(resolve, 120))
try {
  await pause()
  renderer.onEvent({ type: 'text_delta', text: '# 调查购物车\n读取实现并修复空数组分支。\n' })
  renderer.onEvent({ type: 'tool_start', id: '1', name: 'edit_file', input: { path: 'src/cart.js' } })
  renderer.onEvent({ type: 'tool_end', id: '1', name: 'edit_file', result: { isError: false, content: 'edited src/cart.js', details: { diff: '--- src/cart.js (replacement preview)\n+++ src/cart.js\n-.reduce((a, b) => a + b)\n+.reduce((a, b) => a + b, 0)' } } })
  await pause()
  renderer.onEvent({ type: 'text_delta', text: '\n**验证完成**\n```ts\ncartTotal([]) === 0\n```\n' })
  renderer.onEvent({ type: 'run_end', reason: 'done', usageDelta: emptyUsage(), context: { nextEstimatedInputTokens: 0 } })
} finally { renderer.close() }
await mkdir('evidence', { recursive: true })
await writeFile('evidence/renderer-tty.cast', [JSON.stringify({ version: 2, width: 80, height: 24, timestamp: Math.floor(Date.now() / 1000), title: 'Synthetic renderer preview; no model called' }), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n')
