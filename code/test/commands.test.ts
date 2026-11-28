import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createNodeEnv } from '../src/env.js'
import { createSessionState, commitSessionSnapshot, loadSessionSnapshot } from '../src/session.js'
import { skillSession, compactSession } from '../src/commands.js'
import { skillMessages } from '../src/skills.js'
import { planContextMessage } from '../src/planning.js'
import { modelUsage, testSystem } from './test-fixtures.js'

test('Skill loading commits one message, survives disk edits and never mutates current before saving', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'byoaa-command-'))
  try {
    const file = path.join(dir, 'review.md')
    await writeFile(file, 'Require test evidence.')
    const current = createSessionState()
    const next = await skillSession(current, file, createNodeEnv(dir), new AbortController().signal)
    assert.deepEqual(current.skills, [])
    assert.equal(next.messages.length, 1)
    assert.equal(await skillSession(next, file, createNodeEnv(dir), new AbortController().signal), next)
    await assert.rejects(commitSessionSnapshot(dir, dir, next))
    assert.equal(current.messages.length, 0)
    const sessionFile = path.join(dir, '.byoaa', 'session.jsonl')
    await commitSessionSnapshot(sessionFile, dir, next)
    await writeFile(file, 'A different rule.')
    assert.deepEqual((await loadSessionSnapshot(sessionFile, dir)).snapshot.state.skills, ['Require test evidence.'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('manual compaction pins Skill, keeps task despite trailing Plan update, and bills failed summaries', async () => {
  const current = createSessionState()
  current.skills = ['Require evidence.']
  current.messages = [
    { role: 'user', content: 'Original task' },
    { role: 'assistant', content: [{ type: 'text', text: 'Earlier investigation.'.repeat(50) }] },
    planContextMessage(true),
  ]
  let counts = 0
  const result = await compactSession({
    current, config: { contextWindow: 1000, reserveTokens: 100, keepRecentTokens: 0 },
    system: testSystem(), tools: [], signal: new AbortController().signal,
    pinned: skillMessages(current.skills), countInputTokens: async () => ++counts === 1 ? 800 : 100,
    callModel: async (request) => {
      assert.ok(!JSON.stringify(request.messages).includes('Original task'))
      return { content: [{ type: 'text', text: 'Earlier investigation summarized.' }], stop_reason: 'end_turn', usage: modelUsage(25, 5) }
    },
  })
  assert.equal(result.error, undefined)
  assert.match(JSON.stringify(result.next.messages), /Require evidence/)
  assert.equal(result.next.messages.filter((m) => m.content === 'Original task').length, 1)
  assert.equal(result.next.usageTotals.inputTokens, 25)
  assert.equal(current.usageTotals.inputTokens, 0)
  const failed = await compactSession({
    current, config: { contextWindow: 1000, reserveTokens: 100, keepRecentTokens: 0 },
    system: testSystem(), tools: [], signal: new AbortController().signal,
    pinned: [], countInputTokens: async () => 800,
    callModel: async () => ({ content: [], stop_reason: 'max_tokens', usage: modelUsage(17, 8) }),
  })
  assert.ok(failed.error)
  assert.equal(failed.next.messages, current.messages)
  assert.equal(failed.next.usageTotals.inputTokens, 17)
})
