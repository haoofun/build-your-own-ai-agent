import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createNodeEnv, type ExecutionEnv } from '../src/env.js'
import { prepareBash } from '../src/tools.js'

test('bash bounds both streams and retains failures from the middle of a long log', async () => {
  const env: ExecutionEnv = {
    ...createNodeEnv(),
    exec: async () => ({
      code: 1,
      stdout: 'HEAD\n' + 'setup\n'.repeat(1_000) + 'FAILED tests/test_demo.py::test_example\n' + 'detail\n'.repeat(1_000) + 'TAIL',
      stderr: 'warning\n'.repeat(1_000) + 'ERR_END',
    }),
  }
  const result = await prepareBash({ command: 'pytest' }).execute(env, new AbortController().signal)
  assert.equal(result.isError, false)
  assert.match(result.content, /^exit code: 1/)
  assert.match(result.content, /HEAD/)
  assert.match(result.content, /TAIL/)
  assert.match(result.content, /ERR_END/)
  assert.match(result.content, /Reported failures:\nFAILED tests\/test_demo.py::test_example/)
  assert.ok(result.content.length < 6_200)
})

test('bash keeps a complete opt-in log and rejects an existing path before running', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'byoaa-bash-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = createNodeEnv(cwd)
  const signal = new AbortController().signal
  const logPath = "run's full output.log"
  const command = "printf 'FIRST\\n'; i=0; while [ \"$i\" -lt 1500 ]; do printf 'payload line\\n'; i=$((i+1)); done; printf 'LAST\\n' >&2; exit 7"
  const prepared = prepareBash({ command, log_path: logPath })
  assert.match(prepared.approval?.description ?? '', /save combined output to new file/)
  const result = await prepared.execute(env, signal)
  assert.equal(result.isError, false)
  assert.match(result.content, /^exit code: 7/)
  assert.match(result.content, /Full output: run's full output\.log/)
  assert.match(result.content, /LAST/)
  assert.ok(result.content.length < 4_200)
  const full = await readFile(path.join(cwd, logPath), 'utf8')
  assert.equal(full, 'FIRST\n' + 'payload line\n'.repeat(1_500) + 'LAST\n')
  assert.equal((await stat(path.join(cwd, logPath))).mode & 0o777, 0o600)

  const rejected = await prepareBash({ command: 'touch unexpectedly-ran', log_path: logPath }).execute(env, signal)
  assert.match(rejected.content, /Log path already exists/)
  assert.deepEqual((await env.listFiles('.', signal)).map((entry) => entry.name), [logPath])
  assert.equal(await readFile(path.join(cwd, logPath), 'utf8'), full)
})
