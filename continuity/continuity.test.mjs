import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, lifecycle } from './continuity.mjs'
import { store } from './store.mjs'
import { assignment, identify, stopped } from './t3.mjs'
import { t3Fixture } from './t3-fixture.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'poteto-life-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const path = join(root, 'models.md')
  writeFileSync(path, 'original model assignments')
  const t3 = t3Fixture(root)
  const run = (thread, ...args) => cli(args, thread, root, path, t3.file)
  const fire = (thread, event, input = {}, info = {}) =>
    lifecycle(store(root, thread), event, input, info)
  const work = (thread, parent, id, role, goal, ...rest) => {
    t3.delegate(parent, thread, `Build it\nCONTINUITY ${parent} ${id} ${role}\nGoal: ${goal}`)
    return run(thread, 'worker', parent, id, role, goal, ...rest).active
  }
  const tools = (thread, count) => {
    const s = store(root, thread)
    for (let i = 0; i < count; i++) s.admit(s.read().id)
  }
  return { run, fire, path, root, t3, work, tools }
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
  assert.equal(run('a', 'status').active.id, id)
  const next = run('a', 'begin', 'next').active
  assert.throws(() => run('a', 'save', id, 'old', 'ignore'))
  assert.equal(run('a', 'status').active.id, next.id)
  fire('a', 'Interrupt')
  assert.equal(run('a', 'status').active.id, next.id)
})

test('same thread recovers verified checkpoint and pinned models across compaction and a parked turn', (t) => {
  const { run, fire, path } = fixture(t)
  const { id } = run('a', 'begin', 'task').active
  run('a', 'save', id, 'built', 'test', 'command passed', 'worker1')
  writeFileSync(path, 'new defaults')
  fire('a', 'PreCompact')
  const restore = fire('a', 'SessionStart', { source: 'compact' })
  assert.match(restore, /SKILL.md/)
  assert.match(restore, /dispatch\.md/)
  assert.doesNotMatch(restore, /worker\.md/)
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
  assert.ok(run('a', 'status').active)
  fire('a', 'Stop', {}, { pending: false })
  assert.match(fire('a', 'UserPromptSubmit'), /current user request under the same rules/)
  assert.equal(run('a', 'status').active.id, id)
})

test('Stop preserves main status with or without pending children while idle workers close', t => {
  const { run, fire, work } = fixture(t)
  const main = run('p', 'begin', 'first').active
  for (const pending of [false, true, undefined]) {
    fire('p', 'Stop', {}, { pending })
    assert.deepEqual(run('p', 'status').active, main)
  }
  const worker = work('w', 'p', main.id, 'feature', 'build')
  fire('w', 'Stop', {}, { pending: true })
  assert.equal(run('w', 'status').active.id, worker.id)
  fire('w', 'Stop', {}, { pending: false })
  assert.equal(run('w', 'status').active, null)
})

test('begin replaces a goal atomically once workers and handoffs are resolved', t => {
  const { run, work } = fixture(t)
  const first = run('p', 'begin', 'first').active
  run('p', 'save', first.id, 'done', 'next')
  const w = work('w', 'p', first.id, 'feature', 'build')
  assert.equal(run('p', 'begin', 'first').active.id, first.id)
  assert.throws(() => run('p', 'begin', 'second'), /unfinished workers/)
  run('w', 'handoff', w.id, 'built', 'test')
  assert.throws(() => run('p', 'begin', 'second'), /handoffs/)
  run('p', 'ack', first.id, 'w', w.id)
  assert.throws(() => run('p', 'begin', 'x'.repeat(20000)), TypeError)
  assert.equal(run('p', 'status').active.done, 'done')
  const next = run('p', 'begin', 'second').active
  assert.notEqual(next.id, first.id)
  assert.equal(next.goal, 'second')
  assert.equal(next.done, '')
  assert.equal(run('p', 'finish', first.id).finished, false)
  assert.deepEqual(run('p', 'status').active, next)
})

test('begin and status print the exact off command and finish only accepts a recent user command', t => {
  const { run, t3, root, path } = fixture(t)
  const thread = '30c02594-1a6f-46bd-8119-fca546569f8d'
  const command = '/t3-pstack:poteto-mode off ' + thread
  const { active, offCommand } = run(thread, 'begin', 'first')
  assert.equal(offCommand, command)
  assert.equal(run(thread, 'status').offCommand, command)
  const finish = (...args) => run(thread, 'finish', active.id, ...args)
  const refusal = error => error.message.includes(command)
  assert.throws(() => finish(), refusal)
  assert.throws(() => cli(['finish', active.id], thread, root, path, join(root, 'missing')), refusal)
  assert.throws(() => cli(['begin', 'replace'], thread, root, path, join(root, 'missing')), /Cannot read/)
  t3.message(thread, command, { createdAt: new Date(active.createdAt).toISOString() })
  assert.throws(() => finish(), refusal)
  t3.message('another', command)
  t3.message(thread, command, { createdBy: 'agent' })
  t3.message(thread, command, { role: 'assistant' })
  assert.throws(() => finish(), refusal)
  for (const text of ['stop Poteto mode', 'exit poteto', 'turn poteto mode off', 'end pstack mode',
    '"/poteto-mode off"', 'explain ' + command, command + ' now', '/poteto-mode off please',
    '/poteto-mode off not-an-id', '/poteto-mode off 30c02594-1a6f-46bd-8119-fca546569f8e']) {
    t3.message(thread, text)
    assert.throws(() => finish(), refusal, text)
  }
  t3.message(thread, command)
  assert.throws(() => finish(command), refusal)
  assert.ok(finish().finished)
  assert.throws(() => run(thread, 'begin', 'restart'), /off command/)
  assert.equal(run(thread, 'status').active, null)
  t3.message(thread, '/poteto-mode more work')
  assert.ok(run(thread, 'begin', 'restart').active)
})

test('workers require live parent, inherit a snapshot and rotate without mutating parent', (t) => {
  const { run, fire, path, t3, work, tools } = fixture(t)
  const { id } = run('main', 'begin', 'task').active
  writeFileSync(path, 'different')
  assert.throws(() => run('child', 'worker', 'main', 'stale', 'execute', 'build'))
  const w = work('child', 'main', id, 'execute', 'build')
  assert.equal(w.models, 'original model assignments')
  assert.equal(fire('child', 'PostToolUse', {}, { fraction: 0.74 }), '')
  assert.match(fire('child', 'PostToolUse', {}, { fraction: 0.75 }), /HANDOFF/)
  const restore = fire('child', 'SessionStart', { source: 'compact' })
  assert.match(restore, /worker\.md/)
  assert.doesNotMatch(restore, /dispatch\.md/)
  const { HANDOFF } = run('child', 'handoff', w.id, 'built', 'test', 'files')
  assert.equal(HANDOFF.next, 'test')
  assert.equal('models' in HANDOFF, false)
  fire('child', 'Stop', {}, { pending: false })
  assert.deepEqual(run('main', 'status').handoffs[0].record, HANDOFF)
  assert.throws(() => run('child', 'finish', w.id))
  assert.ok(run('main', 'ack', id, 'child', w.id).acknowledged)
  assert.equal(run('child', 'status').active, null)
  t3.end('child')
  const replacement = work('new', 'main', id, 'execute', HANDOFF.next)
  assert.notEqual(replacement.id, w.id)
  assert.equal(replacement.models, w.models)
  tools('new', 48)
  assert.equal(fire('new', 'PostToolUse'), '')
  assert.deepEqual(run('new', 'save', replacement.id, 'built', 'test'), { saved: replacement.id })
  assert.equal(run('main', 'status').active.steps, 0)
  t3.message('main', '/poteto-mode off')
  assert.ok(run('main', 'finish', id).finished)
  assert.throws(() => work('late', 'main', id, 'execute', 'build'))
})

test('worker registration checks checkout paths and manual handoff records the checkout', (t) => {
  const { run, root, path, work } = fixture(t)
  const parent = run('main', 'begin', 'task').active
  for (const invalid of ['.', path, join(root, 'missing')])
    assert.throws(
      () => work('child', 'main', parent.id, 'execute', 'build', invalid),
      /checkout directory/,
    )
  assert.equal(run('child', 'status').active, null)
  const { id } = work('child', 'main', parent.id, 'execute', 'build', root)
  const { HANDOFF } = run('child', 'handoff', id, 'built', 'test')
  assert.equal(HANDOFF.cwd, root)
  assert.equal(HANDOFF.head, undefined)
})

for (const kind of ['main', 'worker']) {
  test(kind + ' gets one notice per high context episode, independent of calls and saves', (t) => {
    const { run, fire, tools, work, root } = fixture(t)
    const parent = run('main', 'begin', 'task').active
    const { id } = kind === 'main' ? parent : work(kind, 'main', parent.id, 'execute', 'build', root)
    const expected = kind === 'main' ? /checkpoint now/ : /HANDOFF/
    const report = fraction => fire(kind, 'PostToolUse', {}, { fraction })
    tools(kind, 48)
    assert.equal(report(null), '')
    assert.equal(report(0.749), '')
    assert.equal(fire(kind, 'PreCompact'), '')
    assert.doesNotMatch(fire(kind, 'SessionStart', { source: 'compact' }), /HANDOFF|checkpoint now/)
    assert.match(report(0.75), expected)
    assert.deepEqual(run(kind, 'save', id, 'built', 'test'), { saved: id })
    assert.equal(report(0.9), '')
    assert.equal(report(null), '')
    assert.equal(report(undefined), '')
    assert.equal(fire(kind, 'PreCompact'), '')
    assert.doesNotMatch(fire(kind, 'SessionStart', { source: 'compact' }), /HANDOFF|checkpoint now/)
    assert.equal(report(1), '')
    assert.equal(report(0), '')
    assert.equal(report(null), '')
    const first = fire(kind, 'PreInvocation', { invocationNum: 0 }, { fraction: 0.8 })
    assert.match(first, /Resume/)
    assert.match(first, expected)
    assert.equal(fire(kind, 'PreInvocation', { invocationNum: 1 }, { fraction: 0.8 }), '')
  })
}

test('manual saves validate progress and preserve the previous checkpoint on failure', (t) => {
  const { run, root, tools } = fixture(t)
  const { id } = run('main', 'begin', 'task').active
  for (const fields of [
    [],
    ['', ''],
    ['built', ' '],
    ['...', '--'],
    ['none', 'test'],
    ['ok', 'TBD'],
    [' Wip. ', 'test'],
  ])
    assert.throws(() => run('main', 'save', id, ...fields), /Specify progress/)
  assert.throws(() => run('main', 'save', id, 'built', 'x'.repeat(20000)), TypeError)
  assert.throws(() => run('main', 'save', 'other', 'built', 'test'), /No matching task/)
  assert.equal(run('main', 'status').active.done, '')
  run('main', 'save', id, 'built', 'test')
  tools('main', 1)
  assert.throws(() => run('main', 'save', id, ' built ', 'test'), /repeats/)
  run('main', 'park', id, 'built', 'test')
  assert.equal(store(root, 'main').read().reason, 'parked')
  run('main', 'save', id, '\u5b8c', '\u67e5')
  assert.equal(run('main', 'status').active.reason, 'save')
})

test('read-only lookup binds only the current native session and skips nested agents', (t) => {
  const { t3 } = fixture(t)
  t3.open('t', 75)
  const find = (input, thread = '') => identify(input, thread, t3.file)
  assert.deepEqual(find({ session_id: 'native:t' }), { thread: 't' })
  assert.equal(find({ conversationId: 'native:t' }).thread, 't')
  assert.ok(!find({ session_id: 'different' }, 't').thread)
  assert.ok(!find({ agent_id: 'nested' }, 't').thread)
  assert.ok(!find({ conversationId: 'native:t', rootConversationId: 'other' }, 't').thread)
  assert.ok(!find({ cwd: process.cwd() }).thread)
})

test('T3 proves a stop only when the thread and every descendant ended', (t) => {
  const { t3, root } = fixture(t)
  const proven = () => stopped('writer', t3.file)
  assert.equal(proven(), false)
  t3.open('writer')
  assert.equal(proven(), false)
  t3.delegate('main', 'writer')
  assert.equal(proven(), false)
  t3.delegate('writer', 'nested')
  t3.delegate('nested', 'native', '', 'provider_native')
  for (const thread of ['writer', 'nested']) {
    t3.end(thread)
    assert.equal(proven(), false)
  }
  t3.end('native')
  assert.equal(proven(), true)
  t3.run("INSERT INTO orchestration_v2_projection_nodes VALUES ('n','nested','tool_call','running')")
  assert.equal(proven(), false)
  t3.run("UPDATE orchestration_v2_projection_nodes SET status='completed'")
  assert.equal(proven(), true)
  t3.run("UPDATE orchestration_v2_projection_runs SET status='new-status' WHERE thread_id='nested'")
  assert.equal(proven(), false)
  assert.equal(stopped('writer', join(root, 'missing')), false)
})

test('a delegation ends when the user takes over the finished child chat', (t) => {
  const { t3 } = fixture(t)
  const read = () => assignment('c', t3.file)
  assert.equal(read(), null)
  t3.delegate('p', 'c', 'Quote CONTINUITY p x y\nCONTINUITY other id role\nCONTINUITY p id role two')
  assert.equal(read().brief, null)
  t3.end('c')
  t3.delegate('p', 'c', 'Quote CONTINUITY p x y\r\nCONTINUITY p id role\r\nGoal: test')
  assert.deepEqual(read().brief, { id: 'id', role: 'role' })
  t3.end('c', 'cancelled')
  assert.equal(read().active, false)
  t3.delegate('p', 'c', 'follow-up without a line')
  assert.deepEqual([read().brief, read().active], [null, true])
  t3.end('c')
  t3.turn('c', 'agent')
  assert.equal(read().parent, 'p')
  t3.end('c')
  t3.turn('c', 'user')
  assert.equal(read().takeover, true)
})

test('high T3 usage cannot trigger rotation during a worker save', (t) => {
  const { run, t3, work } = fixture(t)
  const main = run('main', 'begin', 'task').active
  t3.open('child', 80)
  const worker = work('child', 'main', main.id, 'feature', 'build')
  const saved = run('child', 'save', worker.id, 'built', 'test')
  assert.deepEqual(saved, { saved: worker.id })
  assert.ok(run('child', 'handoff', worker.id, 'built', 'test').HANDOFF)
  assert.equal(run('child', 'status').active.reason, 'handoff')
  assert.equal(run('main', 'status').active.id, main.id)
})

test('registration binds the checkout and parent interruption revokes recovery and saves', (t) => {
  const { run, fire, root, work } = fixture(t)
  const p = run('p', 'begin', 'task').active
  const register = (thread, cwd) => run(thread, 'worker', 'p', p.id, 'feature', 'build', cwd).active
  const w = work('one', 'p', p.id, 'feature', 'build', root)
  assert.equal(register('one', root).id, w.id)
  assert.throws(() => register('one', process.cwd()))
  fire('p', 'Interrupt')
  assert.doesNotMatch(fire('one', 'SessionStart'), /Resume/)
  assert.throws(() => run('one', 'save', w.id, 'bad', 'bad'))
  assert.equal(run('p', 'status').active.id, p.id)
  assert.equal(run('one', 'status').revoked, true)
  assert.throws(() => register('one', root))
  assert.throws(() => run('p', 'begin', 'replacement'), /unfinished workers/)
  run('one', 'finish', w.id)
  assert.throws(() => register('one', root))
  const next = work('two', 'p', p.id, 'feature', 'build', root)
  assert.ok(run('two', 'save', next.id, 'new', 'test').saved)
})

test('registration must match the parent, task and role that T3 recorded', (t) => {
  const { run, t3, root } = fixture(t)
  const p = run('p', 'begin', 'task').active
  const other = store(root, 'other').begin({ goal: 'task', cwd: root })
  const register = (parent, id, role) => run('c', 'worker', parent, id, role, 'build', root)
  assert.throws(() => register('p', p.id, 'feature'), /no current delegation/)
  t3.delegate('p', 'c', `CONTINUITY p ${p.id} feature`)
  assert.throws(() => register('other', other.id, 'feature'), /no current delegation/)
  for (const role of ['verifier', 'feat'])
    assert.throws(() => register('p', p.id, role), /no current delegation/)
  t3.end('c', 'cancelled')
  assert.throws(() => register('p', p.id, 'feature'), /no current delegation/)
})

test('handoff is immutable, retrievable and only the matching parent can acknowledge', (t) => {
  const { run, fire, root, work } = fixture(t)
  const p = run('p', 'begin', 'task').active
  const w = work('c', 'p', p.id, 'feature', 'build', root)
  const { HANDOFF } = run('c', 'handoff', w.id, 'done', 'next')
  fire('c', 'Interrupt')
  assert.throws(() => run('c', 'save', w.id, 'bad', 'bad'))
  assert.throws(() => run('p', 'ack', 'other', 'c', w.id))
  assert.throws(() => run('p', 'ack', p.id, 'c', 'wrong'))
  assert.deepEqual(run('p', 'status').handoffs, [{ thread: 'c', record: HANDOFF }])
  assert.ok(run('p', 'ack', p.id, 'c', w.id).acknowledged)
  assert.equal(run('c', 'status').active, null)
})

test('missing or nonterminal evidence fences the writer and app-owned descendants', (t) => {
  const { t3 } = fixture(t)
  const prefix = 'orchestration_v2_projection_'
  const proven = () => stopped('writer', t3.file)
  t3.delegate('p', 'writer')
  t3.delegate('writer', 'child')
  t3.delegate('child', 'native', '', 'provider_native')
  for (const id of ['writer', 'child', 'native']) t3.end(id)
  for (const id of ['writer', 'child']) {
    assert.equal(proven(), true)
    const update = (table, fields, key = 'thread_id') =>
      t3.run('UPDATE ' + prefix + table + ' SET ' + fields + ' WHERE ' + key + '=?', id)
    for (const status of ['active', 'unknown']) {
      update('provider_threads', "status='" + status + "'")
      assert.equal(proven(), false)
    }
    update('provider_threads', "status='idle'")
    for (const payload of [{ pendingBackgroundTasks: ['busy'] }, {}, { pendingBackgroundTasks: 1 }]) {
      t3.run(
        'UPDATE ' + prefix + 'provider_threads SET payload_json=? WHERE thread_id=?',
        JSON.stringify(payload),
        id,
      )
      assert.equal(proven(), false)
    }
    update('provider_threads', `payload_json='{"pendingBackgroundTasks":[]}'`)
    assert.equal(proven(), true)
    update('subagents', "status='running'", 'child_thread_id')
    assert.equal(proven(), false)
    update('subagents', "status='completed'", 'child_thread_id')
    t3.run('INSERT INTO ' + prefix + "nodes VALUES (?,?,'tool_call','unknown')", id, id)
    assert.equal(proven(), false)
    update('nodes', "status='failed'")
    assert.equal(proven(), true)
    update('runs', 'completed_at=NULL')
    assert.equal(proven(), false)
    update('runs', "completed_at='2026-01-01', status='rolled_back'")
    assert.equal(proven(), true)
  }
  t3.run("UPDATE orchestration_v2_projection_runs SET thread_id='absent' WHERE thread_id='child'")
  assert.equal(proven(), false)
})

test('a native child can lack a run, an app-owned child needs its own provider', (t) => {
  const { t3 } = fixture(t)
  const proven = () => stopped('writer', t3.file)
  t3.delegate('p', 'writer')
  t3.delegate('writer', 'native', '', 'provider_native')
  t3.end('writer')
  t3.end('native', 'idle')
  assert.equal(proven(), true)
  assert.equal(stopped('writer', t3.file, 'p'), true)
  assert.equal(stopped('writer', t3.file, 'other'), false)
  t3.delegate('writer', 'app')
  t3.end('app')
  assert.equal(proven(), true)
  t3.run("UPDATE orchestration_v2_projection_provider_threads SET thread_id='x' WHERE thread_id='app'")
  assert.equal(proven(), false)
  t3.run(
    "UPDATE orchestration_v2_projection_subagents SET child_thread_id=NULL WHERE child_thread_id='app'",
  )
  assert.equal(proven(), false)
})

const codex = 'codex/gpt-6.3-astra reasoningEffort=medium'
const gemini = 'antigravity/gemini-4-neon thought_level=medium'
const claude = 'claudeAgent/claude-opus-5-6 effort=high'
const execute = ['feature, refactoring', 'bug-fix', 'perf-issue', 'hillclimb', 'swarm workers']
const panels = ['arena runners', 'interrogate reviewers', 'arena cross-judge pool']
const original = ['# defaults: 3', '# budget: custom', 'session hook: off', '', '# Design',
  'judgment and prose: ' + claude, '# Execute', ...execute.map(role => role + ': ' + codex),
  '# Review', ...panels.map(role => role + ': ' + claude + ', ' + gemini.replace('medium', 'high') + ', ' + codex.replace('medium', 'high')), ''].join('\r\n')

function sharedSheet(t) {
  const { run, path } = fixture(t)
  writeFileSync(path, original)
  run('a', 'begin', 'first')
  run('b', 'begin', 'second')
  run('a', 'route', 'execute', 'gemini')
  return run
}

test('route pin status shows what B still uses without changing it', t => {
  const run = sharedSheet(t)
  const view = run('b', 'route')
  for (const role of execute) {
    assert.equal(view.Execute[role].current, gemini)
    assert.equal(view.Execute[role].pinned, codex)
  }
  assert.match(view.message, /pinned.*switch.*begin/i)
  assert.equal(run('b', 'status').active.models, original)
  assert.deepEqual(run('a', 'route'), run('c', 'route'))
})

const pinnedExecute = target => Object.fromEntries(execute.map(role =>
  [role, { old: gemini, new: target, pinned: codex }]))

test('route pin changes include Execute when B switches Design', t => {
  const run = sharedSheet(t)
  assert.deepEqual(run('b', 'route', 'design', 'codex').updates, {
    'judgment and prose': { old: claude, new: codex.replace('medium', 'high') },
    ...pinnedExecute(gemini),
  })
})

test('route pin alone changes when B chooses Gemini', t => {
  const run = sharedSheet(t)
  const result = run('b', 'route', 'execute', 'gemini')
  assert.deepEqual(result.updates, pinnedExecute(gemini))
  assert.match(result.message, /sheet was already set.*this chat/i)
  assert.equal(run('b', 'status').active.models, original.replaceAll(codex, gemini))
  assert.match(run('b', 'route', 'execute', 'gemini').message, /nothing changed/i)
})

test('route pin stays on Codex when B restores the sheet', t => {
  const run = sharedSheet(t)
  assert.deepEqual(run('b', 'route', 'execute', 'codex').updates, pinnedExecute(codex))
  assert.equal(run('b', 'status').active.models, original)
})

test('route pin includes missing panel entries after a sheet edit', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, original.split('\r\n').filter(line => !panels.some(p => line.startsWith(p))).join('\r\n'))
  run('b', 'begin', 'build')
  writeFileSync(path, original)
  const { Design, Review } = run('b', 'route')
  const { updates } = run('b', 'route', 'design', 'claude')
  for (const role of panels) {
    const panel = Design[role] ?? Review[role]
    assert.equal(panel.pinned, null)
    assert.deepEqual(updates[role], { old: panel.current, new: panel.current, pinned: null })
  }
})

test('route pin with an invalid entry can be replaced', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, original.replace(claude, 'broken'))
  run('b', 'begin', 'build')
  writeFileSync(path, original)
  const { updates } = run('b', 'route', 'design', 'claude')
  assert.deepEqual(updates['judgment and prose'], { old: claude, new: claude, pinned: 'broken' })
  assert.equal(run('b', 'status').active.models, original)
})

test('route keeps Sonnet when moving other roles to Claude', t => {
  const { run, path } = fixture(t)
  const sonnet = 'claudeAgent/claude-sonnet-5-6 effort=medium'
  const sheet = original.replace('swarm workers: ' + codex, 'swarm workers: ' + sonnet)
  writeFileSync(path, sheet)
  run('p', 'route', 'all', 'claude')
  assert.equal(readFileSync(path, 'utf8'), sheet.replaceAll(codex, claude.replace('high', 'medium')))
})

test('route previews and preserves priority on Codex', t => {
  const { run, path } = fixture(t)
  const priority = codex + ' serviceTier=priority'
  const sheet = original.replace(codex, priority)
  writeFileSync(path, sheet)
  const preview = run('p', 'route')
  run('p', 'route', 'execute', 'codex')
  assert.equal(readFileSync(path, 'utf8'), sheet)
  assert.equal(preview.Execute['feature, refactoring'].codex, priority)
})

test('route skips Claude on Antigravity for both Gemini sources and destinations', t => {
  const { run, path } = fixture(t)
  const other = 'antigravity/claude-opus-5-5 thought_level=medium'
  const sheet = original.replace(codex, other)
  writeFileSync(path, sheet)
  assert.equal(run('p', 'route').Execute['feature, refactoring'].gemini, gemini)
  run('p', 'route', 'execute', 'gemini')
  assert.equal(readFileSync(path, 'utf8'), original.replaceAll(codex, gemini))
})

test('route reports only changes with both entries', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, original.replace('bug-fix: ' + codex, 'bug-fix: ' + gemini))
  assert.deepEqual(run('p', 'route', 'execute', 'codex').updates, { 'bug-fix': { old: gemini, new: codex } })
})

test('route says when nothing changed', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, original)
  const result = run('p', 'route', 'execute', 'codex')
  assert.match(result.message, /nothing changed/i)
  assert.deepEqual(result.updates, {})
})

test('route refuses ANSI bytes without changing begin', t => {
  const { run, path } = fixture(t)
  const bytes = Buffer.concat([Buffer.from('2320b1e0c2ebc8cecef10d0a', 'hex'), Buffer.from(original)])
  writeFileSync(path, bytes)
  assert.ok(run('p', 'begin', 'build').active.models.endsWith(original))
  assert.throws(() => run('p', 'route', 'execute', 'gemini'), /UTF-8/)
  assert.deepEqual(readFileSync(path), bytes)
})

test('route round trips through a link, preserving encoding, unrelated lines and existing pins', t => {
  const { run, path, work } = fixture(t)
  const target = path + '.txt'
  renameSync(path, target)
  symlinkSync(target, path)
  for (const encoding of ['utf8', 'utf16le']) {
    const bytes = text => Buffer.from('\uFEFF' + text, encoding)
    writeFileSync(target, bytes(original))
    const { id } = run('p', 'begin', 'build').active
    const old = 'old-' + encoding
    work(old, 'p', id, 'feature', 'build')
    assert.throws(() => run(old, 'route', 'execute', 'gemini'), /main chat/)
    const view = JSON.stringify(run('p', 'route'))
    for (const name of ['Design', 'Execute', 'Review', ...execute, ...panels, gemini]) assert.ok(view.includes(name), name)
    assert.deepEqual(readFileSync(target), bytes(original))
    const moved = original.replaceAll(codex, gemini)
    for (let i = 0; i < 2; i++) {
      run('p', 'route', 'execute', 'gemini')
      assert.deepEqual(readFileSync(target), bytes(moved))
    }
    assert.equal(run('p', 'status').active.models, moved)
    assert.equal(run(old, 'status').active.models, original)
    assert.equal(work('new-' + encoding, 'p', id, 'feature', 'build').models, moved)
    run('p', 'route', 'execute', 'codex')
    assert.deepEqual(readFileSync(target), bytes(original))
  }
})

test('route outside Poteto preserves panels, accepts Setup inheritance and appends missing roles', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, original)
  run('p', 'route', 'design', 'codex')
  run('p', 'route', 'all', 'claude')
  assert.equal(readFileSync(path, 'utf8'), original.replaceAll(codex, claude.replace('high', 'medium')))

  const setup = ['judgment and prose', ...execute, ...panels].map(role => role + ': inherit-parent').join('\n')
  writeFileSync(path, setup)
  run('p', 'route', 'all', 'claude')
  assert.equal(readFileSync(path, 'utf8'), setup.replace(/inherit-parent/g, (value, index) =>
    index < setup.indexOf('arena runners') ? claude : value))
  writeFileSync(path, 'judgment and prose: claudeAgent/claude-fable-5-2 effort=medium\nbug-fix: auto')
  run('p', 'route', 'execute', 'claude')
  assert.equal(readFileSync(path, 'utf8').split(claude).length, 6)
  writeFileSync(path, 'judgment and prose: antigravity/gemini-custom thought_level=low\nbug-fix: codex/custom reasoningEffort=max')
  run('p', 'route', 'execute', 'gemini')
  assert.match(readFileSync(path, 'utf8'), /bug-fix: antigravity\/gemini-custom thought_level=xhigh\nfeature, refactoring: antigravity\/gemini-custom thought_level=low/)
  assert.equal(run('p', 'status').active, null)
})

for (const [level, entry] of [
  ['ultra', codex.replace('medium', 'ultra')],
  ['persistent', codex.replace('medium', 'persistent')],
  ['ultrathink', claude.replace('high', 'ultrathink')],
]) test('route caps ' + level + ' at xhigh', t => {
  const { run, path } = fixture(t)
  writeFileSync(path, 'bug-fix: ' + entry)
  const preview = run('p', 'route').Execute['bug-fix']
  assert.equal(preview.gemini, gemini.replace('medium', 'xhigh'))
  run('p', 'route', 'execute', 'gemini')
  assert.match(readFileSync(path, 'utf8'), /^bug-fix: antigravity\/gemini-4-neon thought_level=xhigh$/m)
})

test('route refuses invalid switches and sheets without edits', t => {
  const { run, path } = fixture(t)
  for (const [type, provider, sheet, fault] of [
    ['review', 'gemini', original, /two model families/],
    ['other', 'gemini', original, /design.*execute.*all/],
    ['design', 'other', original, /claude.*codex.*gemini/],
    ['execute', 'claude', original + 'bad line', /line/],
    ['execute', 'claude', 'arena runners: ' + codex, /two model families/],
    ['execute', 'claude', 'bug-fix: auto\nbug-fix: auto', /twice/],
  ]) {
    writeFileSync(path, sheet)
    assert.throws(() => run('p', 'route', type, provider), fault)
    assert.equal(readFileSync(path, 'utf8'), sheet)
  }
})
