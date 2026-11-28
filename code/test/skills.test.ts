import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExecutionEnv } from '../src/env.js'
import {
  createSessionState,
  parseSessionState,
  parseSessionSnapshot,
} from '../src/session.js'
import {
  loadSkill,
  MAX_LOADED_SKILLS,
  MAX_SKILL_CHARS,
  MAX_TOTAL_SKILL_CHARS,
} from '../src/skills.js'

const signal = new AbortController().signal

function envReturning(body: string): ExecutionEnv {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected operation in Skill read fixture')
  }
  return {
    cwd: '/repo',
    absolutePath: (value) =>
      value.startsWith('/') ? value : `/repo/${value}`,
    readFile: async () => body,
    writeFile: unexpected,
    listFiles: unexpected,
    exec: unexpected,
    execFile: unexpected,
  }
}

test('loads the complete body once and freezes it in SessionState', async () => {
  const state = createSessionState()
  const first = await loadSkill(
    state.skills,
    '/skills/review.md',
    envReturning('Always cite tests before finishing.'),
    signal,
  )
  const second = await loadSkill(
    first.skills,
    '/another/review.md',
    envReturning('Always cite tests before finishing.'),
    signal,
  )

  assert.equal(first.loaded, true)
  assert.equal(second.loaded, false)
  assert.deepEqual(second.skills, [
    'Always cite tests before finishing.',
  ])
  assert.deepEqual(state.skills, [])
})

test('rejects empty and oversized Skills', async () => {
  await assert.rejects(
    loadSkill(
      createSessionState().skills,
      '/skills/empty.md',
      envReturning('   '),
      signal,
    ),
    /empty/,
  )
  await assert.rejects(
    loadSkill(
      createSessionState().skills,
      '/skills/huge.md',
      envReturning('x'.repeat(MAX_SKILL_CHARS + 1)),
      signal,
    ),
    /exceeds/,
  )
})

test('enforces the same count and cumulative bounds while loading', async () => {
  const byCount = createSessionState()
  byCount.skills = Array.from(
    { length: MAX_LOADED_SKILLS },
    (_, index) => `skill-${index}`,
  )
  await assert.rejects(
    loadSkill(
      byCount.skills, '/skills/one-more.md',
      envReturning('one more'), signal,
    ),
    /at most/,
  )

  const byTotal = createSessionState()
  byTotal.skills = [
    'a'.repeat(MAX_SKILL_CHARS),
    'b'.repeat(MAX_TOTAL_SKILL_CHARS - MAX_SKILL_CHARS - 10),
  ]
  await assert.rejects(
    loadSkill(
      byTotal.skills, '/skills/too-much.md',
      envReturning('c'.repeat(11)), signal,
    ),
    /total characters/,
  )
})

test('rejects snapshots missing Skills without clearing Plan mode', () => {
  const current = { ...createSessionState(), planMode: true }
  const { skills: _skills, ...withoutSkills } = current
  const envelope = { cwd: '/repo', savedAt: 1 }
  assert.throws(() => parseSessionSnapshot({
    ...envelope, state: withoutSkills,
  }), /Session snapshot state is invalid/)
  assert.equal(parseSessionSnapshot({ ...envelope, state: current }).state.planMode, true)
  const { planMode: _planMode, ...missingMode } = current
  assert.throws(() => parseSessionSnapshot({
    ...envelope, state: missingMode,
  }), /Session snapshot state is invalid/)
  assert.throws(() => parseSessionSnapshot({
    cwd: '/repo',
    savedAt: 1,
    state: { ...current, skills: [42] },
  }), /Session snapshot state is invalid/)
  assert.equal(
    parseSessionState({ ...current, skills: ['same', 'same'] }),
    undefined,
  )
  assert.equal(
    parseSessionState({
      ...current,
      skills: Array.from(
        { length: MAX_LOADED_SKILLS + 1 },
        (_, index) => `skill-${index}`,
      ),
    }),
    undefined,
  )
  assert.equal(
    parseSessionState({
      ...current,
      skills: [
        'a'.repeat(MAX_SKILL_CHARS),
        'b'.repeat(MAX_SKILL_CHARS),
        'c',
      ],
    }),
    undefined,
  )
})
