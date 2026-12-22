// test-environment: mxc
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { cli, fixture, init, testRuntime } from './hooks-fixture.mjs'
import { store } from './store.mjs'

const suite = 'check.mjs'
const key = 'fixture/repo#3'
const failed = error => error.code === 1 && /fail 1/.test(error.stdout)

async function setup(t) {
  const { home, repo, t3, agent, parent, record, env, state } = fixture(t)
  testRuntime(home)
  const git = init(repo)
  git('remote', 'add', 'origin', 'https://github.com/fixture/repo.git')
  const base = git('rev-parse', 'HEAD').toString().trim()
  for (const file of [suite, 'other.mjs'])
    writeFileSync(join(repo, file), `
      import test from 'node:test'
      import { execFileSync } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      test('suite', () => {
        if (process.env.FAIL_RUN) throw Error('failed')
        if (process.env.DRIFT === 'dirty') writeFileSync('untracked', 'x')
        if (process.env.DRIFT === 'head') execFileSync('git', ['switch', '--detach', 'HEAD^'])
      })
    `)
  git('add', suite, 'other.mjs')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'tests')
  const head = git('rev-parse', 'HEAD').toString().trim()
  const { main, id } = await parent()
  const require = (pr = '3', file = suite, slug = 'fixture/repo') =>
    main.run('require', id, slug, pr, 'main', head, base, file)
  const gate = () => record('p').gate
  const pending = other => store(state, 'p').updateGate(id, value => ({
    ...value, pending: { key: other, until: Date.now() + 10000 },
  }))
  async function verifier(name) {
    const cwd = join(home, name)
    git('worktree', 'add', '--detach', cwd, head)
    const thread = t3.desktop('p', name, 'test', cwd)
    const worker = agent('codex', thread, cwd)
    const { active } = await worker.run('worker')
    const verify = (...files) => promisify(execFile)(process.execPath, [cli, 'verify', 'node', '--test', ...files], {
      cwd, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
    })
    const attest = (pr = '3', slug = 'fixture/repo') =>
      worker.run('attest', active.id, slug, pr, 'main', head, base, 'PASS')
    return { verify, attest, worker }
  }
  const first = await verifier('first')
  await require()
  await first.verify(suite)
  await first.attest()
  return { ...first, verifier, gate, require, env, pending, base, main, id }
}

for (const drift of ['head', 'dirty']) {
  test('a passing suite stays unfinished after ' + drift + ' worktree drift', async t => {
    const { verify, gate, env } = await setup(t)
    env.DRIFT = drift
    const { stderr } = await verify(suite)
    assert.equal(gate().targets[key].runs[suite].exitCode, null)
    assert.match(stderr, /unfinished/i)
  })
}

test('finished and interrupted runs pin only their verifier across targets', async t => {
  const { worker, verify, verifier, main, id, base, env } = await setup(t)
  await main.run('require', id, 'fixture/repo', '4', 'main', base, base, suite)
  const command = 'git switch --detach ' + base
  assert.equal(await (await verifier('second')).worker.check(command), null)
  assert.match(await worker.check(command), /new verifier/)
  env.INTERRUPT_RUN = '1'
  await assert.rejects(verify(suite), /interrupted/)
  assert.match(await worker.check(command), /new verifier/)
})

test('a completed failing rerun under different Windows casing replaces a pass', async t => {
  const { verify, attest, env, require } = await setup(t)
  const alias = process.platform === 'win32' ? 'CHECK.mjs' : suite
  env.FAIL_RUN = '1'
  await assert.rejects(verify(alias), failed)
  await assert.rejects(attest(), /check.mjs/)
  if (alias !== suite) {
    await assert.rejects(require('3', suite + ' ' + alias), /Expected/)
    await require('3', alias)
    delete env.FAIL_RUN
    await verify(suite)
    await attest()
  }
})

test('require and attest identify one PR across repository casing', async t => {
  const { require, attest, gate } = await setup(t)
  await require('3', suite, 'Fixture/REPO')
  assert.deepEqual(Object.keys(gate().targets), [key])
  await attest('3', 'FIXTURE/repo')
  assert.deepEqual(Object.keys(gate().receipts), [key])
})

test('another verifier supersedes both the pass and the pending approval', async t => {
  const { verifier, gate, attest, pending, env } = await setup(t)
  const second = await verifier('second')
  pending(key)
  env.FAIL_RUN = '1'
  await assert.rejects(second.verify(suite), failed)
  assert.equal(gate().receipts[key], undefined)
  assert.equal(gate().pending, undefined)
  await assert.rejects(attest(), /check.mjs/)
  delete env.FAIL_RUN
  await second.verify(suite)
  await assert.rejects(attest(), /check.mjs/)
  await second.attest()
})

test('one verify reports and updates exactly the matching targets at a shared head', async t => {
  const { require, verify, attest, gate } = await setup(t)
  await require('4')
  await require('5', 'other.mjs')
  const { stderr } = await verify(suite)
  assert.match(stderr, /fixture\/repo#3/)
  assert.match(stderr, /fixture\/repo#4/)
  assert.doesNotMatch(stderr, /fixture\/repo#5/)
  assert.equal(gate().receipts[key], undefined)
  await attest()
  await attest('4')
  await assert.rejects(attest('5'), /other.mjs/)
  await verify(suite, 'other.mjs')
  assert.deepEqual(Object.keys(gate().targets[key].runs), [suite])
  assert.deepEqual(Object.keys(gate().targets['fixture/repo#5'].runs), ['other.mjs'])
  await attest('5')
  await require('5')
  await assert.rejects(attest('5'), /check.mjs/)
  assert.match((await verify('other.mjs')).stderr, /No runs recorded/)
})

for (const action of ['require', 'rerun']) {
  test(action + ' preserves approval for another PR', async t => {
    const { pending, gate, require, verify } = await setup(t)
    pending('fixture/repo#4')
    if (action === 'require') await require('3', 'other.mjs')
    else await verify(suite)
    assert.equal(gate().pending?.key, 'fixture/repo#4')
  })
}
