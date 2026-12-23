import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync, readFileSync, linkSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { store } from '../continuity/store.mjs'
import { fixture } from './fixture.mjs'
import { mainSession } from './main.mjs'
import { bridge } from './bridge.mjs'

test('failed enrollment preserves the start error when cleanup also fails', async t => {
  const { home, repo } = fixture(t)
  const registry = join(home, 'registry')
  const owner = store(registry, 'agent')
  const api = bridge({ root: home, registry, dedicated: true, enabled: () => true,
    providers: new Map([['codex', { driver: 'codex', verified: () => true, factory() {} }]]),
    userTask: () => 'start', authorizeMain(thread, id) {
      owner.patch(id, { reason: 'handoff' })
      throw Error('start failed')
    } })
  try {
    await assert.rejects(api.prepare({ threadId: 'agent', providerSessionId: 'one', runtimePolicy: { cwd: repo },
      modelSelection: { instanceId: 'codex', model: 'test' } }, false), error => {
      assert.equal(error.message, 'start failed')
      assert.match(error.cleanupError.message, /acknowledgement/)
      return true
    })
  } finally { await api.close() }
})

test('main recovers after a save or resume and rejects inactive records', async t => {
  const { home, repo } = fixture(t)
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  const root = join(home, 'host')
  mkdirSync(root)
  const registry = join(home, 'registry')
  const owner = store(registry, 'parent')
  const record = owner.begin({ cwd: repo, goal: 'recover' })
  const config = { root, registry, enabled: () => true, authorizeMain: () => true }
  const open = () => mainSession(config, 'parent', record, new AbortController().signal)
  owner.patch(record.id, { reason: 'save' })
  const session = await open()
  const read = () => session.call({ op: 'read', path: 'tracked' })
  assert.equal((await read()).stdout, 'original')
  for (const reason of ['compacting', 'parked', 'unknown']) {
    owner.patch(record.id, { reason })
    await assert.rejects(read, /Inactive/)
    await assert.rejects(open, /Inactive/)
  }
  owner.patch(record.id, { reason: 'resuming' })
  const resumed = await open()
  assert.equal((await resumed.call({ op: 'read', path: 'tracked' })).stdout, 'original')
  owner.finish(record.id)
  const next = owner.begin({ cwd: repo, goal: 'next' })
  await assert.rejects(read, /Inactive/)
  owner.patch(next.id, { reason: 'handoff' })
  await assert.rejects(mainSession(config, 'parent', next, new AbortController().signal), /Inactive/)
})

test('main writes only its ignored record and private runtime', async t => {
  const { home, repo, git } = fixture(t)
  const root = join(home, 'host')
  mkdirSync(root)
  const registry = join(home, 'registry')
  const owner = store(registry, 'parent')
  const record = owner.begin({ cwd: repo, goal: 'plan' })
  const config = { root, registry, enabled: () => true, authorizeMain: () => true }
  const open = () => mainSession(config, 'parent', record, new AbortController().signal)
  const sibling = join(repo, '.audit/poteto/other')
  const s = await open()
  mkdirSync(sibling)
  const base = '.audit/poteto/' + record.id + '/'
  const path = base + 'plan.md'
  const shell = code => s.call({ op: 'shell', argv: [process.execPath, '-e', code] })
  assert.equal((await s.call({ op: 'edit', path, text: 'plan' })).exitCode, 0)
  assert.equal((await s.call({ op: 'patch', path, before: 'plan', after: 'done' })).exitCode, 0)
  assert.equal((await s.call({ op: 'read', path })).stdout, 'done')
  for (const name of ['resume.md', 'evidence/trace.txt', 'scratch/draft']) {
    assert.equal((await s.call({ op: 'edit', path: base + name, text: name })).exitCode, 0)
    assert.equal(readFileSync(join(repo, base, name), 'utf8'), name)
  }
  const trail = base + 'decisions.tsv'
  const draft = (base + 'scratch/draft').replaceAll('/', '\\')
  const del = file => s.call({ op: 'shell', argv: ['cmd', '/d', '/c', 'del ' + file + ' & if exist ' + file + ' exit /b 1'] })
  assert.equal((await del(draft)).exitCode, 0)
  assert.equal(existsSync(join(repo, draft)), false)
  const blocked = await del('tracked')
  assert.notEqual(blocked.exitCode, 0)
  assert.match(blocked.stderr, /Filesystem access denied/)
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  for (const row of ['first', 'second'])
    assert.equal((await shell(`require('fs').appendFileSync('${trail}', '${row}\\n')`)).exitCode, 0)
  assert.equal(readFileSync(join(repo, trail), 'utf8'), 'first\nsecond\n')
  await s.call({ op: 'checkpoint', done: 'checked destinations', next: 'test boundaries' })
  const checkpoint = join(repo, base, 'checkpoint.json')
  const first = JSON.parse(readFileSync(checkpoint, 'utf8'))
  assert.equal(first.recordId, record.id)
  assert.equal(first.done, 'checked destinations')
  assert.equal(first.next, 'test boundaries')
  function denied(result) {
    assert.notEqual(result.exitCode, 0)
    assert.ok(result.stderr.includes(base), result.stderr)
    for (const name of ['plan.md', 'decisions.tsv', 'resume.md', 'evidence/', 'scratch/', 'checkpoint.json', 'delegate_task'])
      assert.ok(result.stderr.includes(name), name)
    assert.match(result.stderr, /only for orchestration/i)
    assert.match(result.stderr, /production edits.*subagents/i)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(JSON.stringify(result), /private-marker|at Object|node:fs|Return to the parent/)
    assert.ok(!result.stderr.includes(repo))
  }
  for (const path of ['tracked', '.audit/poteto/other/file', '.audit/poteto/file', join(repo, 'private-marker')])
    denied(await s.call({ op: 'edit', path, text: 'bad' }))
  for (const path of ['missing/private-marker', base + '..\\other\\private-marker', 'tracked'])
    denied(await s.call({ op: 'patch', path, before: 'original', after: 'bad' }))
  denied(await s.call({ op: 'shell', argv: ['git', 'push', 'private-marker'] }))
  denied(await shell("console.log('private-marker');require('fs').writeFileSync('.git/HEAD','bad')"))
  await s.call({ op: 'checkpoint', done: 'checked refusals', next: 'check unrelated failures' })
  const mismatch = await s.call({ op: 'patch', path, before: 'missing', after: 'bad' })
  assert.match(mismatch.stderr, /Expected a unique match/)
  const missing = await s.call({ op: 'patch', path: base + 'missing', before: 'x', after: 'y' })
  assert.match(missing.stderr, /ENOENT/)
  const failure = await shell("console.error('invalid argument EPERM: expected a number');process.exit(7)")
  assert.equal(failure.exitCode, 7)
  assert.match(failure.stderr, /invalid argument/)
  const windows = await shell("console.error('Access is denied.');process.exit(5)")
  denied(windows)
  assert.equal(windows.exitCode, 5)
  for (const result of [mismatch, missing, failure]) assert.doesNotMatch(result.stderr, /delegate_task/)
  assert.equal((await shell("require('fs').writeFileSync(process.env.TEMP+'/ok','ok')")).exitCode, 0)
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  await assert.rejects(s.call({ op: 'commit' }))
  await s.call({ op: 'checkpoint', done: 'verified', next: 'report' })
  assert.equal(owner.read().done, 'verified')
  const latest = JSON.parse((await s.call({ op: 'read', path: base + 'checkpoint.json' })).stdout)
  assert.equal(latest.done, 'verified')
  assert.equal(latest.next, 'report')
  assert.equal(git('status', '--porcelain', '--', base), '')
  linkSync(join(repo, 'tracked'), join(s.audit, 'link'))
  await assert.rejects(s.call({ op: 'read', path }), /hard link/)
  owner.finish(record.id)
  await assert.rejects(s.call({ op: 'read', path }), /Inactive/)
  await assert.rejects(s.call({ op: 'checkpoint', done: 'stale', next: 'overwrite' }), /Inactive/)
  assert.deepEqual(JSON.parse(readFileSync(checkpoint, 'utf8')), latest)
  const next = owner.begin({ cwd: repo, goal: 'next' })
  symlinkSync(sibling, join(repo, '.audit/poteto', next.id), 'junction')
  await assert.rejects(mainSession(config, 'parent', next, new AbortController().signal), /canonical/)
})
