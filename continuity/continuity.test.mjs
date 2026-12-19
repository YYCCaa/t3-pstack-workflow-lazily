import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cli, identify, lifecycle } from './continuity.mjs'
import { store } from './store.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'poteto-life-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const path = join(root, 'models.md')
  writeFileSync(path, 'original model assignments')
  const run = (thread, ...args) => cli(args, thread, root, path)
  const fire = (thread, event, input = {}, info = {}) =>
    lifecycle(store(root, thread), event, input, info)
  return { run, fire, path, root }
}

test('only explicit activation creates state, isolated by thread and run', (t) => {
  const { run, fire } = fixture(t)
  for (const event of [
    'SessionStart',
    'UserPromptSubmit',
    'PostToolUse',
    'PreCompact',
    'PreInvocation',
    'Stop',
  ])
    assert.equal(fire('a', event, { prompt: 'what is $t3-pstack:poteto-mode?' }), '')
  assert.equal(run('a', 'status').active, null)
  const { id } = run('a', 'begin', 'goal').active
  assert.equal(fire('b', 'SessionStart'), '')
  assert.equal(fire('a', 'SessionStart', { source: 'fork' }), '')
  assert.match(fire('a', 'SessionStart', { source: 'resume' }), new RegExp(id))
  fire('a', 'SessionStart', { source: 'clear' })
  assert.equal(run('a', 'status').active, null)
  const next = run('a', 'begin', 'next').active
  assert.throws(() => run('a', 'save', id, 'old', 'ignore'))
  assert.equal(run('a', 'status').active.id, next.id)
  fire('a', 'Interrupt')
  assert.equal(run('a', 'status').active, null)
})

test('same thread recovers verified checkpoint and pinned models across compaction and a parked turn', (t) => {
  const { run, fire, path } = fixture(t)
  const { id } = run('a', 'begin', 'task').active
  run('a', 'save', id, 'built', 'test', 'command passed', 'worker1')
  writeFileSync(path, 'new defaults')
  fire('a', 'PreCompact')
  const restore = fire('a', 'SessionStart', { source: 'compact' })
  assert.match(restore, /SKILL.md/)
  assert.doesNotMatch(restore, /command passed/)
  const r = run('a', 'status').active
  assert.equal(r.models, 'original model assignments')
  assert.deepEqual(
    [r.done, r.next, r.evidence, r.workers],
    ['built', 'test', 'command passed', 'worker1'],
  )
  run('a', 'park', id, 'tested', 'wait')
  fire('a', 'Stop')
  assert.match(fire('a', 'PreInvocation', { invocationNum: 0 }), /Resume/)
  fire('a', 'Stop', {}, { pending: true })
  assert.ok(run('a', 'status').active)
  fire('a', 'Stop')
  assert.equal(fire('a', 'UserPromptSubmit'), '')
  assert.equal(run('a', 'status').active, null)
})

test('workers require live parent, inherit a snapshot and rotate without mutating parent', (t) => {
  const { run, fire, path } = fixture(t)
  const { id } = run('main', 'begin', 'task').active
  writeFileSync(path, 'different')
  assert.throws(() => run('child', 'worker', 'main', 'stale', 'execute', 'build'))
  const w = run('child', 'worker', 'main', id, 'execute', 'build').active
  assert.equal(w.models, 'original model assignments')
  assert.equal(fire('child', 'PostToolUse', {}, { fraction: 0.74 }), '')
  assert.match(fire('child', 'PostToolUse', {}, { fraction: 0.75 }), /HANDOFF/)
  assert.match(fire('child', 'SessionStart', { source: 'compact' }), /worker.md/)
  const { HANDOFF } = run('child', 'handoff', w.id, 'built', 'test', 'files')
  assert.equal(HANDOFF.next, 'test')
  assert.equal('models' in HANDOFF, false)
  fire('child', 'Stop')
  assert.equal(run('child', 'status').active, null)
  const replacement = run('new', 'worker', 'main', id, 'execute', HANDOFF.next).active
  assert.notEqual(replacement.id, w.id)
  assert.equal(replacement.models, w.models)
  const messages = Array.from({ length: 32 }, () => fire('new', 'PreInvocation', { invocationNum: 1 }))
  assert.match(messages[11], /checkpoint/)
  assert.match(messages[31], /HANDOFF/)
  assert.equal(run('main', 'status').active.steps, 0)
  assert.ok(run('main', 'finish', id).finished)
  assert.throws(() => run('late', 'worker', 'main', id, 'execute', 'build'))
})

test('read-only lookup binds only the current native session and skips nested agents', (t) => {
  const { root } = fixture(t)
  const path = join(root, 'test.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id, active_provider_thread_id, deleted_at, archived_at);
    CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id, payload_json);
    INSERT INTO orchestration_v2_projection_threads VALUES ('t','p',NULL,NULL);
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('p','{"nativeThreadRef":{"nativeId":"session"},"contextUsage":{"usedTokens":75,"maxTokens":100}}');`)
  db.close()
  assert.deepEqual(identify({ session_id: 'session' }, '', path), { thread: 't', fraction: 0.75 })
  assert.equal(identify({ conversationId: 'session' }, '', path).thread, 't')
  assert.ok(!identify({ session_id: 'different' }, 't', path).thread)
  assert.ok(!identify({ agent_id: 'nested' }, 't', path).thread)
  assert.ok(!identify({ conversationId: 'session', rootConversationId: 'other' }, 't', path).thread)
  assert.ok(!identify({ cwd: process.cwd() }, '', path).thread)
})

test('a milestone can trigger and complete rotation even without lifecycle events', (t) => {
  const { run, root, path } = fixture(t)
  const main = run('main', 'begin', 'task').active
  const worker = run('child', 'worker', 'main', main.id, 'feature', 'build').active
  const saved = cli(['save', worker.id, 'built', 'test'], 'child', root, path, () => 0.8)
  assert.match(saved.action, /HANDOFF/)
  assert.ok(run('child', 'handoff', worker.id, 'built', 'test').HANDOFF)
  assert.equal(run('child', 'status').active, null)
  assert.equal(run('main', 'status').active.id, main.id)
})
