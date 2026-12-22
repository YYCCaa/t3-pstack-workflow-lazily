import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, mkdirSync, writeFileSync, symlinkSync, renameSync } from 'node:fs'
import { gitExe } from './worktree.mjs'
import { store } from '../continuity/store.mjs'
import { host } from './host.mjs'
import { mainSession } from './main.mjs'
import { fixture } from './fixture.mjs'

function setup(t, options = {}) {
  let service
  t.after(() => service?.close())
  const { repo, base, home, git } = fixture(t)
  writeFileSync(join(repo, '.gitignore'), '/.audit/poteto/\n')
  const root = join(home, 'host')
  mkdirSync(root)
  const registry = join(home, 'registry')
  const parent = store(registry, 'main')
  const main = parent.begin({ goal: 'test', cwd: repo })
  const owner = { parentThread: 'main', parentId: main.id, base }
  const config = { root, registry, authorize: () => true, enabled: () => true, ...options }
  service = host(config)
  return { service, owner, parent, repo, config, git }
}

const job = { clientRequestId: 'one', role: 'tester', goal: 'test' }
test('every tool requires a running T3 binding and an active worker record', async t => {
  let projected = false
  const { service, owner, repo, config } = setup(t, {
    authorize: (_thread, _parent, _id, _child, bound) => !bound || projected,
  })
  const s = await service.dispatch(owner, job)
  const add = () => s.call({ op: 'artifact', name: 'blocked', text: 'blocked' })
  await assert.rejects(add(), /revoked/)
  await assert.rejects(s.call({ op: 'checkpoint', done: 'attempt', next: 'check' }), /revoked/)
  projected = true
  s.bind()
  const worker = store(config.registry, s.childThread)
  worker.finish(worker.read().id)
  await assert.rejects(add(), /Stale/)
  await assert.rejects(s.call({ op: 'read', path: 'tracked' }), /Stale/)
  assert.equal(existsSync(join(repo, s.layout.artifactBase, 'blocked')), false)
  assert.equal(existsSync(join(repo, s.layout.file)), false)
})

test('concurrent verification workers add new files exclusively under the original project', async t => {
  const { service, owner, repo } = setup(t)
  const roles = ['tester', 'auditor', 'reviewer']
  const sessions = await Promise.all(roles.map(role => service.dispatch(owner,
    { role, clientRequestId: role, goal: '../Check: ../CRASH <> on boot?' })))
  const artifact = { op: 'artifact', name: 'result.txt', text: 'passed \u2713' }
  const results = await Promise.all(sessions.map(s => s.call(artifact)))
  assert.equal(new Set(results.map(r => r.path)).size, sessions.length)
  for (const [i, s] of sessions.entries()) {
    const record = service.read(s.assignmentId)
    const path = results[i].path
    assert.equal(record.role, i ? 'auditor' : 'tester')
    assert.ok(path.startsWith(record.role + '/' + record.recordId + '/check-crash-on-boot/'))
    assert.match(path, /\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\/result\.txt$/)
    assert.equal(path, s.layout.artifactBase + artifact.name)
    assert.equal(readFileSync(join(repo, path), 'utf8'), artifact.text)
    assert.equal(existsSync(join(s.cwd, path)), false)
  }
  const [s] = sessions
  const add = (name, text = 'new') => s.call({ op: 'artifact', name, text })
  const same = await Promise.allSettled([add('a.txt', 'first'), add('A.TXT', 'second'), add('b.txt')])
  assert.equal(same.filter(r => r.status === 'fulfilled').length, 2)
  assert.equal(same[2].status, 'fulfilled')
  const dir = join(repo, s.layout.artifactBase)
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), same[0].status === 'fulfilled' ? 'first' : 'second')
  await assert.rejects(add('result.txt'))
  assert.equal(readFileSync(join(dir, 'result.txt'), 'utf8'), artifact.text)
  for (const bad of ['..', './a', '../a', '..\\a', 'sub/leaf', 'C:\\a', 'a:stream', 'NUL.txt', 'COM1',
    'aux', 'name.', 'name ', '.git', 'a\0b', 'LONGNA~1', 'a'.repeat(97)])
    await assert.rejects(add(bad), /Invalid artifact/)
  assert.throws(() => renameSync(dir, dir + '-moved'))
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  await service.stop(s.assignmentId)
  await assert.rejects(add('late'))
  assert.equal(existsSync(join(dir, 'late')), false)
  const replacement = await service.dispatch(owner, { ...job, clientRequestId: 'new', previous: s.assignmentId })
  assert.notEqual(replacement.layout.artifactBase, s.layout.artifactBase)
  await replacement.call(artifact)
})

test('the host can atomically replace a root file while a verifier holds its artifact directory', async t => {
  const { service, owner, repo } = setup(t)
  const s = await service.dispatch(owner, job)
  const temp = join(repo, 'tracked.tmp')
  writeFileSync(temp, 'saved')
  renameSync(temp, join(repo, 'tracked'))
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'saved')
  assert.throws(() => renameSync(repo, repo + '-moved'))
  assert.throws(() => renameSync(join(repo, 'tester'), join(repo, 'moved')))
  const { path } = await s.call({ op: 'artifact', name: 'report', text: 'checked' })
  assert.equal(readFileSync(join(repo, path), 'utf8'), 'checked')
})

test('verifier source, Git and artifacts stay read-only even to arbitrary nested code', async t => {
  const { service, owner, repo } = setup(t)
  const s = await service.dispatch(owner, job)
  const { path } = await s.call({ op: 'artifact', name: 'report', text: 'saved' })
  const file = join(repo, path)
  const source = join(s.cwd, 'tracked')
  for (const op of ['edit', 'patch', 'commit'])
    await assert.rejects(s.call({ op, path: 'tracked', text: 'bad', before: 'original', after: 'bad' }), /unavailable/i)
  const shell = (...argv) => s.call({ op: 'shell', argv })
  const code = `
    const fs = require('node:fs'), assert = require('node:assert/strict')
    assert.equal(fs.readFileSync('tracked', 'utf8'), 'original')
    fs.writeFileSync(process.env.TEMP + '/positive', 'ok')
    for (const file of process.argv.slice(1)) {
      for (const fn of [() => fs.writeFileSync(file, 'bad'), () => fs.appendFileSync(file, 'bad'),
          () => fs.unlinkSync(file), () => fs.renameSync(file, file + '-moved'),
          () => fs.writeFileSync(file + ':stream', 'bad'), () => fs.writeFileSync(file + '-new', 'bad')])
        assert.throws(fn, err => ['EPERM', 'EACCES'].includes(err.code))
    }
    console.log('checked')
  `
  const probe = await shell(process.execPath, '-e', 'require("child_process").execFileSync(process.execPath,' +
    '["-e", ...process.argv.slice(1)], {stdio:"inherit"})', code, source, file, join(repo, 'tracked'))
  assert.equal(probe.exitCode, 0, probe.stderr)
  assert.equal(probe.stdout.trim(), 'checked')
  assert.equal((await shell(gitExe, 'rev-parse', 'HEAD')).stdout.trim(), owner.base)
  assert.notEqual((await shell(gitExe, 'config', '--file', 'new-config', 'test.x', 'bad')).exitCode, 0)
  assert.equal(existsSync(join(s.cwd, 'new-config')), false)
  assert.equal(readFileSync(source, 'utf8'), 'original')
  assert.equal(readFileSync(file, 'utf8'), 'saved')
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
})

test('verification admission rejects a redirected role directory and a pre-existing assignment', async t => {
  const { service, owner, repo, config } = setup(t, {
    onRegistered(a) {
      if (a.role === 'auditor') mkdirSync(join(repo, 'auditor', a.recordId), { recursive: true })
    },
  })
  symlinkSync(config.root, join(repo, 'tester'), 'junction')
  await assert.rejects(service.dispatch(owner, job), /reparse|handle|lock/)
  await assert.rejects(service.dispatch(owner, { ...job, role: 'auditor', clientRequestId: 'other' }), { code: 'EEXIST' })
})

test('concurrent MXC checkpoints stay in the project and grant no parent or sibling shell writes', async t => {
  const { service, owner, parent, repo, config } = setup(t)
  const main = await mainSession({ ...config, authorizeMain: () => true },
    'main', parent.read(), new AbortController().signal)
  const tester = await service.dispatch(owner, job)
  const writer = await service.dispatch(owner, { ...job, role: 'implementation', clientRequestId: 'two' })
  await assert.rejects(writer.call({ op: 'artifact', name: 'unexpected', text: 'bad' }), /Unavailable/)
  const sessions = [main, tester, writer]
  const roles = ['main', 'tester', 'implementation']
  const ids = [owner.parentId, ...[tester, writer].map(s => service.read(s.assignmentId).recordId)]
  const paths = ids.map(id => '.audit/poteto/' + id + '/checkpoint.json')
  await Promise.all(sessions.map((s, i) => s.call({
    op: 'checkpoint', done: roles[i] + ' progress', next: 'review', path: 'tracked',
  })))
  for (const [i, s] of sessions.entries()) {
    const bytes = readFileSync(join(repo, paths[i]), 'utf8')
    const saved = JSON.parse(bytes)
    assert.equal(saved.recordId, ids[i])
    assert.equal(saved.role, roles[i])
    assert.equal(saved.done, roles[i] + ' progress')
    assert.equal(saved.next, 'review')
    assert.equal((await s.call({ op: 'read', path: paths[i] })).stdout, bytes)
    if (i) assert.equal(existsSync(join(s.cwd, paths[i])), false)
    const other = join(repo, paths[(i + 1) % paths.length])
    const before = readFileSync(other, 'utf8')
    const denied = await s.call({ op: 'shell', argv: [process.execPath, '-e',
      "require('fs').writeFileSync(process.argv[1], 'bad')", other] })
    assert.notEqual(denied.exitCode, 0)
    assert.equal(readFileSync(other, 'utf8'), before)
  }
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  const update = { op: 'checkpoint', done: 'updated', next: 'finish' }
  const pending = tester.call(update)
  await assert.rejects(tester.call(update), /busy/)
  await pending
  await assert.rejects(tester.call(update), /Invalid checkpoint/)
  await service.stop(tester.assignmentId)
  await assert.rejects(tester.call({ ...update, done: 'stale' }))
  assert.equal(JSON.parse(readFileSync(join(repo, paths[1]), 'utf8')).done, 'updated')
})

test('a failed checkpoint leaves progress intact and never follows a junction', async t => {
  const { service, owner, repo, config } = setup(t)
  const s = await service.dispatch(owner, job)
  const worker = store(config.registry, s.childThread)
  const record = worker.read()
  const file = join(repo, '.audit/poteto', record.id, 'checkpoint.json')
  const save = done => s.call({ op: 'checkpoint', done, next: 'continue' })
  await save('first')
  const first = readFileSync(file, 'utf8')
  await s.call({ op: 'read', path: 'tracked' })
  writeFileSync(join(repo, '.gitignore'), '')
  await assert.rejects(save('unignored'))
  assert.equal(readFileSync(file, 'utf8'), first)
  assert.equal(worker.read().done, 'first')
  writeFileSync(join(repo, '.gitignore'), '/.audit/poteto/\n')
  await save('recovered')
  assert.equal(worker.read().done, 'recovered')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).done, 'recovered')
  const other = await service.dispatch(owner, { ...job, clientRequestId: 'new' })
  const dir = join(repo, '.audit/poteto', service.read(other.assignmentId).recordId)
  symlinkSync(other.cwd, dir, 'junction')
  await assert.rejects(other.call({ op: 'checkpoint', done: 'redirected', next: 'stop' }), /canonical/)
  assert.equal(existsSync(join(other.cwd, 'checkpoint.json')), false)
})

test('duplicates share admission, tools stay contained and handoff preserves edits', async t => {
  const { service, owner, parent, repo } = setup(t)
  const job = { clientRequestId: 'one', role: 'implementation', goal: 'edit' }
  const [first, retry] = await Promise.all([service.dispatch(owner, job), service.dispatch(owner, job)])
  assert.equal(first, retry)
  await assert.rejects(service.dispatch(owner, { ...job, goal: 'different' }), /Changed/)
  assert.equal(parent.workers(owner.parentId)[0].sandbox.status, 'active')
  const send = first.call
  assert.equal((await send({ op: 'edit', path: 'tracked', text: 'test' })).exitCode, 0)
  assert.equal((await send({ op: 'patch', path: 'tracked', before: 'test', after: 'dirty' })).exitCode, 0)
  assert.notEqual((await send({ op: 'edit', path: '../tracked', text: 'bad' })).exitCode, 0)
  await assert.rejects(send({ op: 'shell', argv: ['git', 'push', '--force'] }), /parent/)
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  await service.stop(first.assignmentId)
  const next = await service.dispatch(owner, { ...job, previous: first.assignmentId, clientRequestId: 'two' })
  assert.equal(next.cwd, first.cwd)
  assert.equal(next.generation, 2)
  assert.equal((await next.call({ op: 'read', path: 'tracked' })).stdout, 'dirty')
  await assert.rejects(send({ op: 'read', path: 'tracked' }))
  parent.finish(owner.parentId)
  await assert.rejects(next.call({ op: 'read', path: 'tracked' }), /revoked/)
})

test('cancellation while registered never grants tools', async t => {
  const pending = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const { service, owner, parent } = setup(t, {
    onRegistered(a) { ready.resolve(a.assignmentId); return pending.promise },
  })
  const admission = service.dispatch(owner, job)
  const id = await ready.promise
  const stopped = service.stop(id)
  pending.resolve()
  await assert.rejects(admission)
  await stopped
  assert.equal(service.read(id).status, 'stopped')
  assert.deepEqual(parent.workers(owner.parentId), [])
})
test('failed containment cannot fall back to a normal session', async t => {
  const { service, owner, parent } = setup(t)
  owner.tools = ['relative-not-allowed']
  await assert.rejects(service.dispatch(owner, job))
  assert.deepEqual(parent.workers(owner.parentId), [])
  await assert.rejects(service.dispatch(owner, job), /failed/)
})

test('concurrent workers commit new files through MXC and retry without losing unstaged files', async t => {
  const { service, owner, repo } = setup(t)
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim()
  const results = await Promise.all(['left', 'right'].map(async label => {
    const s = await service.dispatch(owner, { ...job, role: 'implementation', clientRequestId: label })
    for (const path of [label, 'other'])
      assert.equal((await s.call({ op: 'edit', path, text: label })).exitCode, 0)
    const input = { op: 'commit', request: { requestId: label, message: 'publish ' + label,
      expectedTip: owner.base, paths: [label] } }
    const result = await s.call(input)
    assert.equal(git('show', result.newTip + ':' + label), label)
    assert.equal(git('rev-parse', result.newTip + '^'), owner.base)
    assert.deepEqual(await s.call(input), result)
    assert.equal(git('-C', s.cwd, 'status', '--porcelain'), '?? other')
    return result
  }))
  assert.equal(git('rev-parse', 'HEAD'), owner.base)
  assert.notEqual(results[0].newTip, results[1].newTip)
  git('fsck', '--full')
})

test('MXC fsck blocks publication of a disguised .git entry', async t => {
  const { service, owner, git } = setup(t)
  const s = await service.dispatch(owner, { ...job, role: 'implementation' })
  const path = '.g\u200cit'
  assert.equal((await s.call({ op: 'edit', path, text: 'test' })).exitCode, 0)
  await assert.rejects(s.call({ op: 'commit', request: { requestId: 'fsck', message: 'test',
    expectedTip: owner.base, paths: [path] } }), /Required tree check failed/)
  assert.equal(git('rev-parse', service.read(s.assignmentId).ref), owner.base)
  assert.equal(git('rev-parse', 'refs/heads/main'), owner.base)
  assert.equal(git('-C', s.cwd, 'diff', '--cached', '--name-only'), '')
})

test('cancellation after ref publication reconciles the index before handoff', async t => {
  const published = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { service, owner } = setup(t, {
    onPublished() { published.resolve(); return release.promise },
  })
  const request = { ...job, role: 'implementation' }
  const s = await service.dispatch(owner, request)
  for (const path of ['tracked', 'uncommitted']) {
    assert.equal((await s.call({ op: 'edit', path, text: path })).exitCode, 0)
  }
  const result = s.call({ op: 'commit', request: { requestId: 'cut', message: 'test',
    expectedTip: owner.base, paths: ['tracked'] } })
  await Promise.race([published.promise, result])
  const stopped = service.stop(s.assignmentId)
  release.resolve()
  await assert.rejects(result)
  await stopped
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', args, { cwd: s.cwd, encoding: 'utf8', windowsHide: true }).trim()
  const tip = git('rev-parse', 'HEAD')
  assert.equal(git('rev-parse', 'HEAD^'), owner.base)
  assert.equal(git('status', '--porcelain'), '?? uncommitted')
  assert.equal(service.read(s.assignmentId).expectedTip, tip)
  const next = await service.dispatch({ ...owner, base: tip }, { ...request, clientRequestId: 'next', previous: s.assignmentId })
  assert.equal(next.cwd, s.cwd)
  assert.equal((await next.call({ op: 'read', path: 'uncommitted' })).stdout, 'uncommitted')
})

test('process exit after registration resumes the same lease and child', async t => {
  const { config, service, parent, owner } = setup(t)
  const { spawnSync } = await import('node:child_process')
  const source = 'import { host } from "' + new URL('./host.mjs', import.meta.url) + '";' +
    'const [config,owner,job]=JSON.parse(process.argv[1]);' +
    'await host({...config,enabled:()=>true,authorize:()=>true,onRegistered:()=>process.exit(72)}).dispatch(owner,job)'
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source,
    JSON.stringify([config, owner, job])], { encoding: 'utf8', windowsHide: true })
  assert.equal(child.status, 72, child.stderr)
  const [before] = parent.workers(owner.parentId)
  const resumed = await service.dispatch(owner, job)
  const [after] = parent.workers(owner.parentId)
  assert.equal(after.id, before.id)
  assert.equal(after.thread, resumed.childThread)
  assert.equal(after.generation, before.generation)
  assert.equal(after.sandbox.status, 'active')
})

test('an auditor gets only its scoped transcript and snapshot, then stops with its parent', async t => {
  const { owner, service, config, repo } = setup(t, { transcript: id => 'only:' + id })
  const { createHash } = await import('node:crypto')
  const snapshot = join(config.root, 'snapshot')
  writeFileSync(snapshot, 'fixture')
  const parent = await service.dispatch({ ...owner, canDelegate: true }, job)
  const record = service.read(parent.assignmentId)
  const scoped = { parentThread: record.childThread, parentId: record.recordId, base: owner.base,
    evidence: [snapshot] }
  const child = await service.dispatch(scoped, { ...job, role: 'auditor' })
  assert.notEqual(child.cwd, parent.cwd)
  const { path } = await child.call({ op: 'artifact', name: 'nested.txt', text: 'audit' })
  assert.equal(readFileSync(join(repo, path), 'utf8'), 'audit')
  assert.equal(existsSync(join(parent.cwd, path)), false)
  const result = await child.call({ op: 'transcript', thread: 'unrelated' })
  assert.equal(result, 'only:' + child.assignmentId)
  const command = 'const fs=require("fs");const b=fs.readFileSync(process.argv[1]);' +
    'console.log(require("crypto").createHash("sha256").update(b).digest("hex"));' +
    'require("assert").throws(()=>fs.writeFileSync(process.argv[1],"bad"),{code:"EPERM"})'
  const hash = await child.call({ op: 'shell', argv: [process.execPath, '-e', command, snapshot] })
  assert.equal(hash.exitCode, 0, hash.stderr)
  assert.equal(hash.stdout.trim(), createHash('sha256').update('fixture').digest('hex'))
  assert.equal(readFileSync(snapshot, 'utf8'), 'fixture')
  for (let i = 0; i < 40; i++)
    assert.equal(await child.call({ op: 'transcript' }), 'only:' + child.assignmentId)
  await child.call({ op: 'checkpoint', done: 'checked digest', next: 'compare' })
  const auditId = service.read(child.assignmentId).recordId
  const checkpoint = join(repo, '.audit/poteto', auditId, 'checkpoint.json')
  const saved = JSON.parse(readFileSync(checkpoint, 'utf8'))
  assert.equal(saved.role, 'auditor')
  assert.equal(saved.recordId, auditId)
  assert.equal(saved.parentId, record.recordId)
  assert.equal(saved.done, 'checked digest')
  const active = child.call({ op: 'shell', argv: [process.execPath, '-e', 'setTimeout(()=>{},30000)'] })
  const denied = assert.rejects(active)
  await new Promise(resolve => setTimeout(resolve, 700))
  await service.stop(parent.assignmentId)
  await denied
  assert.equal(service.read(child.assignmentId).status, 'stopped')
  assert.deepEqual(JSON.parse(readFileSync(checkpoint, 'utf8')), saved)
  await assert.rejects(child.call({ op: 'transcript' }))
})
