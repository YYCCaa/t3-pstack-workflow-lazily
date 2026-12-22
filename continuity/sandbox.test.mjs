// test-environment: mxc
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { lifecycle } from './continuity.mjs'
import { guard } from './guard.mjs'
import { store } from './store.mjs'
import { t3Fixture } from './t3-fixture.mjs'
import { gitFixture } from './git-fixture.mjs'

function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'sandbox-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(home, 'main')
  const root = join(home, '.local/state/t3-pstack/continuity')
  mkdirSync(repo)
  const env = { ...process.env, ...gitFixture(home, repo) }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe', windowsHide: true })
  git('init')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base')
  function checkout(name) {
    const path = join(home, name)
    gitFixture(home, path)
    git('worktree', 'add', '--detach', path)
    return realpathSync.native(path)
  }
  const parent = store(root, 'parent')
  const main = parent.begin({ goal: 'ship', models: 'pinned', cwd: repo })
  const child = store(root, 'child')
  const assignment = {
    parentThread: parent.thread,
    parentId: main.id,
    assignmentId: 'task',
    role: 'implementation',
    goal: 'build',
    cwd: checkout('child'),
    generation: 1,
    policyVersion: 'v1',
  }
  return { home, root, parent, main, child, assignment, checkout }
}

test('one parent sees all three reservations before provider startup', (t) => {
  const { root, parent, main, assignment, checkout } = fixture(t)
  const roles = ['implementation', 'tester', 'auditor']
  for (const role of roles) {
    store(root, role).registerSandbox({
      ...assignment,
      assignmentId: 'task-' + role,
      role,
      cwd: role === 'implementation' ? assignment.cwd : checkout(role),
    })
  }
  const workers = parent.workers(main.id)
  assert.deepEqual(workers.map((w) => w.role).sort(), roles.sort())
  assert.equal(new Set(workers.map((w) => w.cwd)).size, 3)
  assert.ok(workers.every((w) => w.sandbox.status === 'pending'))
})

test('provider lifecycle events cannot release or resume a pending reservation', (t) => {
  const { child, assignment } = fixture(t)
  const record = child.registerSandbox(assignment)
  for (const event of ['Stop', 'Interrupt', 'SessionStart', 'UserPromptSubmit']) {
    assert.equal(lifecycle(child, event, {}, { pending: false }), '')
    assert.deepEqual(child.read(), record)
  }
})

test('a later user turn cannot bypass pending admission through the provider hook', (t) => {
  const { home, child, assignment, parent } = fixture(t)
  const t3 = t3Fixture(home)
  child.registerSandbox(assignment)
  t3.delegate(parent.thread, child.thread)
  t3.end(child.thread)
  t3.turn(child.thread)
  const hook = fileURLToPath(new URL('./pretool.mjs', import.meta.url))
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const input = provider === 'antigravity'
      ? { toolCall: { name: 'read_file', args: {} } }
      : { tool_name: 'Read', tool_input: {} }
    const reply = JSON.parse(execFileSync(process.execPath, ['--no-warnings', hook, provider], {
      env: { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home, T3CODE_THREAD_ID: child.thread },
      input: JSON.stringify(input),
      encoding: 'utf8',
      windowsHide: true,
    }))
    assert.equal(reply.decision ?? reply.hookSpecificOutput?.permissionDecision, 'deny', provider)
    assert.match(reply.reason ?? reply.hookSpecificOutput.permissionDecisionReason, /pending/)
  }
})

for (const role of ['implementation', 'tester', 'auditor']) {
  test(role + ' gets an exclusive pending lease without a prompt', (t) => {
    const { root, parent, main, child, assignment } = fixture(t)
    assignment.role = role
    const worker = child.registerSandbox(assignment)
    assert.equal(worker.models, main.models)
    assert.equal(worker.kind, 'worker')
    assert.deepEqual(parent.workers(main.id), [{
      thread: child.thread,
      id: worker.id,
      role,
      cwd: assignment.cwd,
      readOnly: false,
      generation: 1,
      assignmentId: 'task',
      sandbox: { status: 'pending', policyVersion: 'v1' },
    }])
    assert.throws(() => parent.assertFree(join(worker.cwd, 'file')), /leased/)
    const saved = child.patch(worker.id, { done: 'prepared' })
    assert.deepEqual(store(root, child.thread).registerSandbox(assignment), saved)
    assert.equal(parent.workers(main.id).length, 1)
    assert.equal(child.canWrite(saved), false)
    assert.throws(() => child.claim(worker.id), /pending/)
    assert.throws(() => child.begin({ ...assignment, kind: 'worker' }), /pending/)
    for (const options of [{}, { write: true }])
      assert.throws(() => child.admit(worker.id, options), /pending/)
    const assigned = {
      parent: parent.thread, task: main, brief: { id: main.id, role },
      assignmentId: 'task', worktreePath: worker.cwd,
    }
    for (const options of [{}, { assigned }, { assigned, nested: true }])
      for (const tool_name of ['Read', 'Edit', 'Bash'])
        assert.throws(() => guard(child, { tool_name, cwd: worker.cwd }, undefined, options), /pending/)
    assert.deepEqual(child.read(), saved)
  })
}

test('sandbox operations stay available across long runs and still verify ownership', (t) => {
  const { child, assignment } = fixture(t)
  const record = child.registerSandbox(assignment)
  const binding = { ...assignment, recordId: record.id }
  child.sandboxCall(binding, 'activate')
  for (let i = 0; i < 48; i++) child.sandboxCall(binding, 'tool')
  assert.throws(() => child.sandboxCall({ ...binding, generation: 2 }, 'tool'), /Stale/)
  const saved = child.sandboxCall(binding, 'checkpoint', { done: 'built', next: 'test' })
  assert.equal(saved.done, 'built')
  assert.equal(child.sandboxCall(binding, 'tool').next, 'test')
})

test('invalid input and parent or registry overlap leave the checkout unclaimed', (t) => {
  const { child, assignment, main, root, parent } = fixture(t)
  const nested = join(main.cwd, 'nested')
  mkdirSync(nested)
  for (const [key, values] of Object.entries({
    cwd: ['relative', main.cwd, nested, root, dirname(root), assignment.cwd + '/.'],
    role: ['reviewer', null],
    parentThread: ['child', 'absent'],
    parentId: ['invalid'],
    assignmentId: ['', 1],
    goal: [' ', null],
    policyVersion: [' ', 1],
    generation: [0, -1, 1.5, '1', 2],
  }))
    for (const value of values)
      assert.throws(() => child.registerSandbox({ ...assignment, [key]: value }))
  assert.equal(child.read(), null)
  parent.assertFree(assignment.cwd)
  assert.equal(child.registerSandbox(assignment).generation, 1)
})

test('assignment identity and checkout reservation survive competing registrations', (t) => {
  const { root, child, assignment, checkout } = fixture(t)
  const record = child.registerSandbox(assignment)
  const cwd = checkout('other')
  const other = store(root, 'other', () => true)
  for (const change of [
    { role: 'tester' }, { goal: 'changed' }, { assignmentId: 'new' },
    { policyVersion: 'v2' }, { generation: 2 }, { cwd },
  ])
    assert.throws(() => child.registerSandbox({ ...assignment, ...change }))
  assert.throws(() => other.registerSandbox({ ...assignment, cwd }), /assignment/)
  const collision = { ...assignment, assignmentId: 'new', generation: 2 }
  assert.throws(() => other.registerSandbox(collision), /overlaps/)
  assert.throws(() => other.begin({ ...collision, kind: 'worker' }), /Reserved/)
  const nested = join(record.cwd, 'nested')
  mkdirSync(nested)
  assert.throws(() => other.registerSandbox({ ...collision, cwd: nested }), /overlaps/)
  assert.deepEqual(child.read(), record)
  assert.equal(other.read(), null)
})

test('a revoked parent cannot replay or register another child', (t) => {
  const { root, parent, main, assignment, child, checkout } = fixture(t)
  child.registerSandbox(assignment)
  parent.finish(main.id)
  parent.begin({ goal: 'replacement', cwd: main.cwd })
  assert.throws(() => child.registerSandbox(assignment), /Inactive parent/)
  const next = { ...assignment, assignmentId: 'next', cwd: checkout('next') }
  assert.throws(() => store(root, 'other').registerSandbox(next), /Inactive parent/)
})

test('a parent that lent its checkout cannot dispatch with stale ownership', (t) => {
  const { root, parent, main, assignment, child } = fixture(t)
  parent.claim(main.id)
  store(root, 'borrower').begin({
    kind: 'worker',
    parentThread: parent.thread,
    parentId: main.id,
    role: 'feature',
    goal: 'borrow',
    cwd: main.cwd,
  })
  assert.throws(() => child.registerSandbox(assignment), /Inactive parent/)
  assert.equal(child.read(), null)
})

test('legacy readers reserve their checkout against sandbox registration', (t) => {
  const { root, assignment, child } = fixture(t)
  store(root, 'reader').begin({
    ...assignment,
    kind: 'worker',
    assignmentId: 'reader-task',
    readOnly: true,
  })
  assert.throws(() => child.registerSandbox(assignment), /overlaps/)
})

test('a replacement needs a stopped owner, fresh task and exact next generation', (t) => {
  const { root, child, assignment } = fixture(t)
  const first = child.registerSandbox(assignment)
  child.finish(first.id)
  const next = { ...assignment, assignmentId: 'next', generation: 2 }
  assert.throws(() => store(root, 'other').registerSandbox(next), /leased/)
  const other = store(root, 'other', () => true)
  assert.throws(() => other.registerSandbox({ ...assignment, generation: 2 }), /already leased/)
  assert.throws(() => other.registerSandbox({ ...next, generation: 1 }), /generation/)
  assert.equal(other.registerSandbox(next).generation, 2)
  assert.throws(() => child.registerSandbox(assignment), /overlaps/)
})

test('registration recovers a lease published before the worker record', (t) => {
  const { parent, main, child, assignment } = fixture(t)
  mkdirSync(child.file)
  assert.throws(() => child.registerSandbox(assignment))
  assert.throws(() => parent.assertFree(assignment.cwd), /leased/)
  rmdirSync(child.file)
  assert.throws(() => child.registerSandbox({ ...assignment, role: 'tester' }), /changed/)
  const resumed = child.registerSandbox(assignment)
  assert.equal(resumed.generation, 1)
  assert.deepEqual(parent.workers(main.id).map(w => w.id), [resumed.id])
  child.finish(resumed.id)
  assert.throws(() => child.registerSandbox(assignment), /already leased/)
})

test('replay refuses a mismatched or missing lease', (t) => {
  const { root, child, assignment } = fixture(t)
  const worker = child.registerSandbox(assignment)
  const path = join(root, readdirSync(root).find((name) => name.endsWith('.lease')))
  writeFileSync(path, JSON.stringify({ ...worker, thread: 'other', access: 'write' }))
  assert.throws(() => child.registerSandbox(assignment), /ownership/)
  rmSync(path)
  assert.throws(() => child.registerSandbox(assignment), /ownership/)
  assert.deepEqual(child.read(), worker)
})
