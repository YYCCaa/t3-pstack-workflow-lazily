// test-environment: host
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { commit } from './commit.mjs'

async function repository(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'commit test-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const parent = join(root, 'parent')
  const hooks = join(root, 'hooks')
  await mkdir(parent)
  await mkdir(hooks)
  const gitAt = cwd => (args, { env, stdin } = {}) => new Promise((done, reject) => {
    const child = execFile('git', ['-c', 'core.hooksPath=' + hooks, ...args], {
      cwd, windowsHide: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-config'),
        GIT_OPTIONAL_LOCKS: '0', ...env,
      },
    }, (error, stdout) => error ? reject(error) : done(stdout))
    child.stdin.end(stdin)
  })
  const main = gitAt(parent)
  await main(['init', '-b', 'main'])
  await writeFile(join(parent, 'tracked'), 'original\n')
  await writeFile(join(parent, 'delete'), 'obsolete\n')
  await main(['add', '.'])
  await main(['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-m', 'base'])
  const expectedTip = (await main(['rev-parse', 'HEAD'])).trim()
  async function worker(workerId) {
    const cwd = join(root, 'checkout-' + workerId)
    const branch = 'workers/' + workerId + '/run'
    await main(['worktree', 'add', '-b', branch, cwd, expectedTip])
    const checkout = gitAt(cwd)
    const gitDir = resolve((await checkout(['rev-parse', '--absolute-git-dir'])).trim())
    const git = (args, options) => checkout(['--git-dir=' + gitDir, '--work-tree=' + cwd, ...args], options)
    const assignment = {
      assignmentId: 'assignment-' + workerId, workerId, role: 'implementation', generation: 1,
      ref: 'refs/heads/' + branch, expectedTip, cwd, gitDir, commonDir: join(parent, '.git'),
      commitScratch: join(root, 'indexes-' + workerId), allowedPaths: ['tracked', 'delete', 'sub/-[literal]'],
    }
    const request = { requestId: 'first', expectedTip, paths: ['tracked'], message: 'change\n\n--body\n' }
    const services = {
      journal: join(root, 'journal'), git, assertCurrent: async () => {}, check: async () => true,
    }
    const tip = async () => (await git(['rev-parse', 'HEAD'])).trim()
    const run = () => commit(assignment, request, services)
    await writeFile(join(cwd, 'tracked'), workerId + '\n')
    return { assignment, request, services, run, tip, cwd, git, main }
  }
  return worker
}

test('two linked worktrees publish independently with literal files and explicit deletions', async t => {
  const worker = await repository(t)
  const a = await worker('a')
  const b = await worker('b')
  await mkdir(join(a.cwd, 'sub'))
  await writeFile(join(a.cwd, 'sub/-[literal]'), 'included')
  await writeFile(join(a.cwd, 'sub/-l'), 'unrelated')
  await unlink(join(a.cwd, 'delete'))
  a.request.paths.push('delete', 'sub/-[literal]')
  let checked
  a.services.check = async tree => {
    checked = tree
    assert.equal(await a.git(['show', tree + ':sub/-[literal]']), 'included')
    return true
  }
  const results = await Promise.all([a.run(), b.run()])
  assert.equal(results[0].treeId, checked)
  for (const [i, w] of [a, b].entries()) {
    assert.deepEqual(results[i], {
      oldTip: w.request.expectedTip, newTip: await w.tip(), paths: w.request.paths,
      treeId: (await w.git(['rev-parse', 'HEAD^{tree}'])).trim(),
    })
    assert.equal((await w.git(['rev-parse', 'HEAD^'])).trim(), w.request.expectedTip)
    assert.equal(await w.git(['show', 'HEAD:tracked']), w.assignment.workerId + '\n')
    assert.equal(await w.git(['log', '-1', '--format=format:%B']), w.request.message)
    assert.equal(await w.git(['diff', '--cached']), '')
  }
  assert.equal(await a.git(['ls-tree', '-r', '--name-only', 'HEAD']), 'sub/-[literal]\ntracked\n')
  assert.equal(await b.git(['status', '--porcelain']), '')
  assert.equal((await a.main(['rev-parse', 'HEAD'])).trim(), a.request.expectedTip)
  assert.equal(await a.main(['status', '--porcelain']), '')
  await a.main(['fsck', '--full'])
})

for (const when of ['before', 'after']) {
  test('retry ' + when + ' publication preserves later edits and reuses the proposal', async t => {
    const worker = await repository(t)
    const { assignment, request, services, run, tip, git, cwd } = await worker('retry')
    const checks = []
    services.check = async tree => { checks.push(tree); return true }
    let proposed
    services.git = async (args, options) => {
      if (!args.includes('update-ref')) return git(args, options)
      proposed = args.at(-2)
      if (when === 'after') await git(args, options)
      throw new Error('interrupted')
    }
    await assert.rejects(run(), /interrupted/)
    assert.equal(await tip(), when === 'after' ? proposed : request.expectedTip)
    services.git = git
    await writeFile(join(cwd, 'tracked'), 'later edit')
    await writeFile(join(cwd, 'other'), 'keep this too')
    await assert.rejects(commit(assignment, { ...request, message: 'different' }, services), /conflict/)
    await assert.rejects(commit({ ...assignment, generation: 2 }, request, services), /conflict/)
    const result = await run()
    assert.equal(result.newTip, proposed)
    assert.deepEqual(checks, when === 'before' ? [result.treeId, result.treeId] : [result.treeId])
    assignment.expectedTip = result.newTip
    assert.deepEqual(await run(), result)
    assert.equal((await git(['rev-list', '--count', request.expectedTip + '..HEAD'])).trim(), '1')
    assert.equal(await git(['show', ':tracked']), 'retry\n')
    assert.equal(await readFile(join(cwd, 'tracked'), 'utf8'), 'later edit')
    assert.equal(await readFile(join(cwd, 'other'), 'utf8'), 'keep this too')
    assert.equal(await git(['diff', '--cached']), '')
    await git(['add', 'tracked'])
    await assert.rejects(run(), /staged edits/)
    assert.equal(await git(['show', ':tracked']), 'later edit')
  })
}

test('malformed requests and unauthorized paths fail before invoking Git', async t => {
  const worker = await repository(t)
  const { assignment, request, services, tip } = await worker('validate')
  let calls = 0
  services.git = async () => { calls++; throw new Error('unexpected Git invocation') }
  for (const change of [
    { requestId: '' }, { expectedTip: 'HEAD' }, { message: '\0' }, { message: '  ' },
    { paths: [] }, { paths: ['tracked', 'tracked'] }, { paths: ['not-allowed'] },
    { paths: 'tracked' }, { ref: assignment.ref }, { env: {} },
  ]) await assert.rejects(commit(assignment, { ...request, ...change }, services))
  for (const path of ['../file', 'a//b', './file', '.GiT/config', '.gitmodules', 'git~1/index',
    '/root', 'C:/file', '\\\\server\\share', 'file:ads', 'NUL.txt', 'con ', 'file.', ':(glob)*', 'x\0']) {
    const a = { ...assignment, allowedPaths: [path] }
    await assert.rejects(commit(a, { ...request, paths: [path] }, services))
  }
  for (const change of [
    { ref: 'refs/heads/workers/validate/other' }, { role: 'tester' }, { role: 'auditor' },
    { generation: 0 }, { expectedTip: '1'.repeat(40) },
  ]) await assert.rejects(commit({ ...assignment, ...change }, request, services))
  assert.equal(calls, 0)
  assert.equal(await tip(), request.expectedTip)
})

test('refuses links, directories, unchanged and missing files', async t => {
  const worker = await repository(t)
  const { assignment, request, run, tip, cwd } = await worker('files')
  await mkdir(join(cwd, 'directory'))
  await link(join(cwd, 'tracked'), join(cwd, 'hard'))
  await symlink(join(cwd, 'directory'), join(cwd, 'alias'), 'junction')
  for (const path of ['alias/new', 'directory', 'hard', 'delete', 'absent']) {
    assignment.allowedPaths = request.paths = [path]
    await assert.rejects(run(), /Redirected|regular|unchanged/)
  }
  assert.equal(await tip(), request.expectedTip)
})

test('refuses an alternate stream attached to an otherwise valid file', async t => {
  const worker = await repository(t)
  const { cwd, run, tip, request } = await worker('streams')
  await writeFile(join(cwd, 'tracked:extra'), 'private')
  await assert.rejects(run(), /Unsupported file streams/)
  assert.equal(await tip(), request.expectedTip)
})

test('an open staging input cannot be replaced or overwritten during Git reads', async t => {
  const worker = await repository(t)
  const { cwd, run, git, services } = await worker('pinned')
  let attempted = false
  services.git = async (args, options) => {
    if (args.includes('update-index')) {
      const file = join(cwd, 'tracked')
      await assert.rejects(rename(file, file + '.old'), { code: /^(EPERM|EACCES|EBUSY)$/ })
      await assert.rejects(writeFile(file, 'changed'), { code: /^(EPERM|EACCES|EBUSY)$/ })
      attempted = true
    }
    return git(args, options)
  }
  const result = await run()
  assert.ok(attempted)
  assert.equal(await git(['show', result.newTip + ':tracked']), 'pinned\n')
})

test('refuses unexpected configuration, worktree pointers, operations, HEAD and staged edits', async t => {
  const worker = await repository(t)
  const { assignment, request, cwd, git, run, tip } = await worker('state')
  const { gitDir } = assignment
  await git(['config', 'filter.example.clean', 'untrusted'])
  await assert.rejects(run(), /configuration/)
  await git(['config', '--unset', 'filter.example.clean'])
  await writeFile(join(cwd, '.gitattributes'), 'tracked filter=example\n')
  await assert.rejects(run(), /filter/)
  await unlink(join(cwd, '.gitattributes'))
  const pointer = join(gitDir, 'gitdir')
  const original = await readFile(pointer)
  await writeFile(pointer, join(cwd, 'other'))
  await assert.rejects(run(), /pointer/)
  await writeFile(pointer, original)
  for (const name of ['MERGE_HEAD', 'index.lock']) {
    const file = join(gitDir, name)
    await writeFile(file, request.expectedTip)
    await assert.rejects(run(), /in progress/)
    assert.equal(await readFile(file, 'utf8'), request.expectedTip)
    await unlink(file)
  }
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
  await assert.rejects(run(), /HEAD/)
  await git(['symbolic-ref', 'HEAD', assignment.ref])
  await git(['add', 'tracked'])
  await assert.rejects(run(), /staged edits/)
  assert.equal(await git(['show', ':tracked']), 'state\n')
  assert.equal(await tip(), request.expectedTip)
})

test('failed checks and revocation leave the branch and managed index alone', async t => {
  const worker = await repository(t)
  const { services, run, git, tip, request } = await worker('checks')
  services.check = async () => false
  await assert.rejects(run(), /check failed/)
  let active = true
  services.check = async () => { active = false; return true }
  services.assertCurrent = async () => { if (!active) throw new Error('revoked') }
  await assert.rejects(run(), /revoked/)
  assert.equal(await tip(), request.expectedTip)
  assert.equal(await git(['diff', '--cached']), '')
})

test('a competing update wins the race and its tip survives all retries', async t => {
  const worker = await repository(t)
  const { assignment, services, run, tip, git, request } = await worker('stale')
  const other = (await git(['-c', 'user.name=Other', '-c', 'user.email=test@example.org',
    'commit-tree', 'HEAD^{tree}', '-p', request.expectedTip, '-m', 'concurrent'])).trim()
  services.git = async (args, options) => {
    if (args.includes('update-ref')) {
      await git(['update-ref', assignment.ref, other, request.expectedTip])
    }
    return git(args, options)
  }
  await assert.rejects(run(), /cannot lock ref/)
  services.git = git
  await assert.rejects(run(), /Stale/)
  request.requestId = 'new'
  await assert.rejects(run(), /Stale/)
  assert.equal(await tip(), other)
  assert.equal(await git(['show', ':tracked']), 'original\n')
})
