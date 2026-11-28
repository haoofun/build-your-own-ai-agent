import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import type {
  DirectoryEntry,
  ExecutionEnv,
} from '../src/env.ts'
import {
  buildSystemPrompt,
  contextUpdateBlocks,
  readContextSnapshot,
  type ContextSnapshot,
  type RuntimeInfo,
} from '../src/system.js'
import { prepareListFiles } from '../src/tools.js'

const RUNTIME: RuntimeInfo = {
  cwd: '/workspace/demo',
  platform: 'darwin',
  shell: '/bin/zsh',
  localDate: '2026-08-24',
  timeZone: 'Asia/Shanghai',
}

function makeEnv(options?: {
  instructions?: string
  gitCode?: number
  gitStatus?: string
  entries?: DirectoryEntry[]
}): ExecutionEnv {
  return {
    cwd: RUNTIME.cwd,
    absolutePath: (filePath) =>
      path.resolve(RUNTIME.cwd, filePath),
    readFile: async (filePath, signal) => {
      signal.throwIfAborted()

      if (
        filePath === '/workspace/demo/CLAUDE.md' &&
        options?.instructions !== undefined
      ) {
        return options.instructions
      }

      const error = new Error(
        `ENOENT: no such file or directory, open '${filePath}'`,
      ) as NodeJS.ErrnoException
      error.code = 'ENOENT'
      throw error
    },
    writeFile: async () => {},
    listFiles: async () => options?.entries ?? [],
    exec: async () => ({
      code: 0,
      stdout: '',
      stderr: '',
    }),
    execFile: async (file, args, signal) => {
      signal.throwIfAborted()
      assert.equal(file, 'git')
      assert.deepEqual(args, [
        '-C',
        '/workspace/demo',
        'status',
        '--short',
        '--branch',
      ])

      return {
        code: options?.gitCode ?? 0,
        stdout: options?.gitStatus ?? '',
        stderr: '',
      }
    },
  }
}

function snapshot(
  projectInstructions = '<project>same</project>',
  runtimeContext = '<runtime>same</runtime>',
): ContextSnapshot {
  return { projectInstructions, runtimeContext }
}

test('builds one stable system block with an explicit cache breakpoint', () => {
  const first = buildSystemPrompt()
  const second = buildSystemPrompt()

  assert.deepEqual(first, second)
  assert.equal(first.length, 1)
  assert.equal(first[0]?.type, 'text')
  assert.match(first[0]?.text ?? '', /coding agent/)
  assert.deepEqual(first[0]?.cache_control, {
    type: 'ephemeral',
    ttl: '5m',
  })
})

test('renders project instructions and runtime facts into a snapshot', async () => {
  const current = await readContextSnapshot(
    makeEnv({
      instructions:
        'Always run npm test before claiming completion.',
      gitStatus:
        '## codex/part3\n' +
        ' M src/agent.ts\n' +
        '?? notes.md\n',
    }),
    RUNTIME,
  )

  assert.match(
    current.projectInstructions,
    /Always run npm test before claiming completion\./,
  )
  assert.match(
    current.projectInstructions,
    /replaces every earlier project-instructions block/,
  )
  assert.match(
    current.runtimeContext,
    /Current working directory: \/workspace\/demo/,
  )
  assert.match(current.runtimeContext, /Platform: darwin/)
  assert.match(current.runtimeContext, /Shell: \/bin\/zsh/)
  assert.match(current.runtimeContext, /Local date: 2026-08-24/)
  assert.match(current.runtimeContext, /Time zone: Asia\/Shanghai/)
  assert.match(current.runtimeContext, /## codex\/part3/)
})

test('renders deterministic fallbacks outside Git and without CLAUDE.md', async () => {
  const current = await readContextSnapshot(
    makeEnv({ gitCode: 128 }),
    RUNTIME,
  )

  assert.match(
    current.projectInstructions,
    /No CLAUDE\.md file was found/,
  )
  assert.match(
    current.runtimeContext,
    /Not a Git repository/,
  )
})

test('emits both context blocks for the first snapshot', () => {
  const current = snapshot()

  assert.deepEqual(
    contextUpdateBlocks(undefined, current),
    [
      { type: 'text', text: current.projectInstructions },
      { type: 'text', text: current.runtimeContext },
    ],
  )
})

test('emits no context blocks for an unchanged snapshot', () => {
  const current = snapshot()

  assert.deepEqual(
    contextUpdateBlocks(current, current),
    [],
  )
})

test('emits only a changed runtime context', () => {
  const previous = snapshot()
  const next = snapshot(
    previous.projectInstructions,
    '<runtime>modified</runtime>',
  )

  assert.deepEqual(
    contextUpdateBlocks(previous, next),
    [{ type: 'text', text: next.runtimeContext }],
  )
})

test('emits only changed project instructions', () => {
  const previous = snapshot()
  const next = snapshot(
    '<project>modified</project>',
    previous.runtimeContext,
  )

  assert.deepEqual(
    contextUpdateBlocks(previous, next),
    [{ type: 'text', text: next.projectInstructions }],
  )
})

test('treats creating and deleting CLAUDE.md as project changes', async () => {
  const missing = await readContextSnapshot(makeEnv(), RUNTIME)
  const present = await readContextSnapshot(
    makeEnv({ instructions: 'new rule' }),
    RUNTIME,
  )
  const deleted = await readContextSnapshot(makeEnv(), RUNTIME)

  assert.deepEqual(
    contextUpdateBlocks(missing, present),
    [{
      type: 'text',
      text: present.projectInstructions,
    }],
  )
  assert.deepEqual(
    contextUpdateBlocks(present, deleted),
    [{
      type: 'text',
      text: deleted.projectInstructions,
    }],
  )
})

test('bounds oversized project instructions deterministically', async () => {
  const env = makeEnv({ instructions: 'x'.repeat(33_000) })
  const first = await readContextSnapshot(env, RUNTIME)
  const second = await readContextSnapshot(env, RUNTIME)

  assert.deepEqual(first, second)
  assert.match(
    first.projectInstructions,
    /Project instructions truncated: 1000 characters omitted/,
  )
  assert.deepEqual(contextUpdateBlocks(first, second), [])
})

test('propagates cancellation without producing a snapshot', async () => {
  const controller = new AbortController()
  const reason = new Error('cancelled')
  controller.abort(reason)

  await assert.rejects(
    readContextSnapshot(
      makeEnv({ instructions: 'rule' }),
      RUNTIME,
      controller.signal,
    ),
    (error) => error === reason,
  )
})

test('list_files returns one bounded directory level', async () => {
  const entries: DirectoryEntry[] = Array.from(
    { length: 201 },
    (_, index) => ({
      name: `file-${String(index).padStart(3, '0')}.txt`,
      type: 'file',
    }),
  )

  entries[0] = {
    name: 'src',
    type: 'directory',
  }

  const result = await prepareListFiles({ path: '.' })
    .execute(
      makeEnv({ entries }),
      new AbortController().signal,
    )

  assert.equal(result.isError, false)
  const output = result.content

  assert.match(output, /^src\//)
  assert.match(output, /\[1 more entries omitted\]$/)
  assert.equal(output.split('\n').length, 201)
})
