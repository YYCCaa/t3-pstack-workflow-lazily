// test-environment: mxc
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { assertCleanWorktree, assertLease, assertVerified } from './git-checks.mjs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './git-checks-fixture.mjs'

const cli = fileURLToPath(new URL('git-checks.mjs', import.meta.url))

test('only clean, merged linked worktrees of the requested repo pass', (t) => {
  const other = fixture(t, false)
  const { repo, wt, git, run, base } = fixture(t)
  const clean = () => assertCleanWorktree(repo, wt)
  assert.equal(run(process.execPath, cli, 'clean', repo, wt), 'ok')
  assert.throws(() => assertCleanWorktree(repo, repo))
  assert.throws(() => assertCleanWorktree(repo, '../other tree'))
  assert.throws(() => assertCleanWorktree(repo, wt, '--force'))
  assert.throws(() => assertCleanWorktree(repo, other.wt), /unlocked linked worktree/)
  git('worktree', 'lock', wt)
  assert.throws(clean)
  git('worktree', 'unlock', wt)
  git('config', 'status.showUntrackedFiles', 'no')
  mkdirSync(join(wt, 'dist'))
  for (const file of ['dist/only-copy', '.env', 'notes']) {
    writeFileSync(join(wt, file), 'unique')
    assert.throws(clean, /changes/)
    rmSync(join(wt, file))
  }
  writeFileSync(join(wt, '.gitignore'), 'edited')
  assert.throws(clean, /changes/)
  git('-C', wt, 'add', '.gitignore')
  assert.throws(clean, /changes/)
  git('-C', wt, 'commit', '-qm', 'unmerged')
  assert.throws(clean)
  git('update-ref', 'refs/remotes/origin/main', base)
  git('merge', '--ff-only', 'topic')
  assert.throws(clean)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  clean()
})

test('a detached commit left in the worktree HEAD reflog blocks cleanup', (t) => {
  const { repo, wt, git } = fixture(t)
  git('-C', wt, 'switch', '--detach')
  git('-C', wt, 'commit', '--allow-empty', '-qm', 'only in HEAD log')
  git('-C', wt, 'switch', 'topic')
  assert.throws(() => assertCleanWorktree(repo, wt), /reflog/)
})

test('only explicit branch leases with full object IDs may force', () => {
  const id = 'a'.repeat(40)
  const pin = '--force-with-lease=refs/heads/team/demo:' + id
  assertLease('git push origin HEAD')
  assertLease('git push ' + pin + ' origin HEAD:team/demo')
  assertLease('git push ' + pin + 'b'.repeat(24))
  for (const flag of [
    '-f',
    '-uf',
    '--force',
    '--for',
    '--mirror',
    '+HEAD:demo',
    '--force-if-includes',
    '--force-with-lease',
    '--force-with-lease=demo:' + id,
    pin.slice(0, -1),
    pin.replace('team/', '../'),
    pin.replace(id, '0'.repeat(40)),
    pin + ' -f',
    pin + ' +HEAD:demo',
    pin + ' --force-with-lease',
  ]) {
    assert.throws(() => assertLease('git -C "repo path" push origin ' + flag), flag)
  }
  assert.throws(() => assertLease('git push ' + pin + ' && git push --force'))
})

test('verification binds both full commit IDs even when the trees match', (t) => {
  const { repo, git, base, run } = fixture(t)
  git('commit', '--allow-empty', '-qm', 'same content')
  const head = git('rev-parse', 'HEAD')
  assert.equal(run(process.execPath, cli, 'verified', repo, head, base, head, base), 'ok')
  assert.throws(() => assertVerified(repo, head, base, base, base))
  assert.throws(() => assertVerified(repo, head, base, head, head))
  for (const bad of [head.slice(0, 8), 'a'.repeat(40), git('rev-parse', 'HEAD^{tree}')]) {
    assert.throws(() => assertVerified(repo, bad, base, bad, base))
  }
})
