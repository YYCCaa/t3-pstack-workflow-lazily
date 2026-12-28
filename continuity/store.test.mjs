import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { store } from './store.mjs'

const input = { goal: 'Ship', models: 'auto', kind: 'worker', role: 'test', cwd: process.cwd() }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'continuity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(dir, 'state')
  return { root, run: store(root, 'thread') }
}

test('begin preserves an active run and patch only changes progress', (t) => {
  const { root, run } = fixture(t)
  assert.equal(run.read(), null)
  const first = run.begin(input)
  assert.deepEqual(first, {
    ...input,
    id: first.id,
    createdAt: first.createdAt,
    updatedAt: first.createdAt,
    steps: 0,
    done: '',
    next: '',
    workers: '',
    evidence: '',
  })
  const fields = {
    done: 'Build',
    next: 'Test',
    workers: 'one',
    evidence: 'log',
    branch: 'main',
    head: 'abc',
    reason: 'limit',
    steps: 2,
  }
  const updated = run.patch(first.id, { ...fields, id: 'other', goal: 'other', extra: 1 })
  assert.deepEqual(updated, { ...first, ...fields, updatedAt: updated.updatedAt })
  assert.deepEqual(store(root, 'thread').begin({ goal: 'other' }), updated)
  assert.deepEqual(run.read(), updated)
})

test('stale workers cannot change or finish another run', (t) => {
  const { run } = fixture(t)
  const { id } = run.begin(input)
  assert.equal(run.finish(id), true)
  assert.equal(run.finish(id), false)
  assert.equal(run.patch(id, {}), null)
  const second = run.begin(input)
  assert.notEqual(second.id, id)
  assert.equal(run.patch(id, { steps: 1 }), null)
  assert.equal(run.finish(id), false)
  assert.deepEqual(run.read(), second)
})

test('thread IDs are opaque and storage is private', (t) => {
  const { root, run } = fixture(t)
  assert.throws(() => store('.', 'id'), TypeError)
  assert.throws(() => store(root, ''), TypeError)
  const other = store(root, '../../thread\0')
  const first = run.begin(input)
  const second = other.begin(input)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(run.read(), first)
  const files = readdirSync(root)
  assert.equal(files.length, 2)
  for (const name of files) {
    assert.match(name, /^[a-f0-9]+\.json$/)
    if (process.platform !== 'win32') {
      assert.equal(statSync(root).mode & 0o077, 0)
      assert.equal(statSync(join(root, name)).mode & 0o077, 0)
    }
  }
})

test('invalid fields leave the previous record intact', (t) => {
  const { run } = fixture(t)
  assert.throws(() => run.begin({ ...input, kind: 'other' }), TypeError)
  const first = run.begin(input)
  for (const fields of [{ steps: -1 }, { evidence: 'x'.repeat(65536) }]) {
    assert.throws(() => run.patch(first.id, { done: 'partial', ...fields }), TypeError)
    assert.deepEqual(run.read(), first)
  }
})

test('corrupt records are ignored and can be replaced', (t) => {
  const { root, run } = fixture(t)
  const first = run.begin(input)
  const path = join(root, readdirSync(root)[0])
  for (const data of ['{', 'null', JSON.stringify({ ...first, models: [] })]) {
    writeFileSync(path, data)
    assert.equal(run.read(), null)
    assert.equal(run.finish(first.id), false)
  }
  assert.notEqual(run.begin(input).id, first.id)
})

test('only workers expire seven days from the last update', (t) => {
  const { run, root } = fixture(t)
  const main = store(root, 'p')
  const active = main.begin({ goal: 'plan' })
  const day = 86400000
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { id } = run.begin(input)
  now += day
  run.patch(id, { steps: 1 })
  now += 7 * day - 1
  assert.equal(run.read().id, id)
  now++
  assert.deepEqual(main.read(), active)
  assert.equal(run.read(), null)
  assert.equal(run.patch(id, {}), null)
  assert.notEqual(run.begin(input).id, id)
})

test('a process exit during a patch leaves the previous run recoverable', async (t) => {
  const { root, run } = fixture(t)
  const first = run.begin(input)
  await promisify(execFile)(process.execPath, [
    '--input-type=module',
    '-e',
    `
      import { store } from '${new URL('./store.mjs', import.meta.url)}'
      const run = store(process.argv[1], 'thread')
      run.patch(run.read().id, { get done() { process.exit(0) } })
      process.exit(1)
    `,
    root,
  ])
  assert.deepEqual(run.begin(input), first)
  assert.equal(run.finish(first.id), true)
})

test('concurrent processes share one run and retain independent patches', async (t) => {
  const { root, run } = fixture(t)
  const fields = ['done', 'next', 'workers', 'evidence', 'reason', 'branch']
  const results = await Promise.all(
    fields.map((key) =>
      promisify(execFile)(process.execPath, [
        '--input-type=module',
        '-e',
        `
      import { store } from '${new URL('./store.mjs', import.meta.url)}'
      const run = store(process.argv[1], 'thread')
      const key = process.argv[2]
      const { id } = run.begin({ goal: 'shared' })
      run.patch(id, { [key]: key })
      console.log(id)
    `,
        root,
        key,
      ]),
    ),
  )
  const record = run.read()
  for (const result of results) assert.equal(result.stdout.trim(), record.id)
  for (const key of fields) assert.equal(record[key], key)
})

test('concurrent writers can register on the same checkout', async (t) => {
  const { root, run } = fixture(t)
  const parent = run.begin({ goal: 'coordinate', cwd: process.cwd() })
  const attempts = Array.from({ length: 4 }, (_, i) =>
    promisify(execFile)(process.execPath, [
      '--input-type=module',
      '-e',
      `
      import { store } from '${new URL('./store.mjs', import.meta.url)}'
      const [dir, thread, parentId] = process.argv.slice(1)
      store(dir, thread).begin({ kind: 'worker', cwd: process.cwd(), goal: 'build', role: 'feature',
        parentThread: 'thread', parentId })
    `,
      root,
      'worker' + i,
      parent.id,
    ]),
  )
  await Promise.all(attempts)
  assert.equal(run.workers(parent.id).length, 4)
  assert.equal(run.canWrite(parent), true)
  const other = store(root, 'other')
  assert.ok(other.canWrite(other.begin({ goal: 'inspect', cwd: parent.cwd })))
})
