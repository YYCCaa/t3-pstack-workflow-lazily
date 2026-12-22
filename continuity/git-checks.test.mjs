import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { devNull, homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCleanWorktree, assertLease, assertVerified } from './git-checks.mjs'
import { gitFiles, prepareGit } from './git-overlay.mjs'

const cli = fileURLToPath(new URL('git-checks.mjs', import.meta.url))
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key]
Object.assign(env, {
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
})

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'git-checks-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(root, 'repo')
  const wt = join(root, 'other tree')
  mkdirSync(repo)
  const run = (file, ...args) =>
    execFileSync(file, args, {
      cwd: repo,
      env,
      windowsHide: true,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const git = (...args) => run('git', ...args)
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, '.gitignore'), 'dist/\n.env\n')
  git('add', '.gitignore')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  git('worktree', 'add', '-q', '-b', 'topic', wt)
  return { root, repo, wt, run, git, base }
}

test('only clean, merged linked worktrees of the requested repo pass', (t) => {
  const { repo, wt, git, run, base } = fixture(t)
  const clean = () => assertCleanWorktree(repo, wt)
  assert.equal(run(process.execPath, cli, 'clean', repo, wt), 'ok')
  assert.throws(() => assertCleanWorktree(repo, repo))
  assert.throws(() => assertCleanWorktree(repo, '../other tree'))
  assert.throws(() => assertCleanWorktree(repo, wt, '--force'))
  assert.throws(() => assertCleanWorktree(fixture(t).repo, wt))
  git('worktree', 'lock', wt)
  assert.throws(clean)
  git('worktree', 'unlock', wt)
  git('config', 'status.showUntrackedFiles', 'no')
  mkdirSync(join(wt, 'dist'))
  writeFileSync(join(wt, 'dist/only-copy'), 'ignored')
  writeFileSync(join(wt, '.env'), 'ignored')
  clean()
  writeFileSync(join(wt, 'notes'), 'untracked')
  assert.throws(clean, /changes/)
  for (const file of ['notes', 'dist/only-copy', '.env']) rmSync(join(wt, file))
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

test('a fetch cannot silently renew an explicit lease after another writer pushes', (t) => {
  const { root, git, base, run } = fixture(t)
  const remote = join(root, 'remote.git')
  git('init', '--bare', '-q', remote)
  git('remote', 'add', 'origin', remote)
  git('push', 'origin', 'HEAD:refs/heads/demo')
  git('commit', '--allow-empty', '-qm', 'other writer')
  git('push', remote, 'HEAD:refs/heads/demo')
  git('fetch', 'origin')
  const pin = '--force-with-lease=refs/heads/demo:' + base
  const dest = base + ':refs/heads/demo'
  assert.equal(run(process.execPath, cli, 'lease', 'git push ' + pin + ' origin ' + dest), 'ok')
  assert.throws(
    () => git('push', '--dry-run', '--porcelain', pin, 'origin', dest),
    (error) => error.stdout.includes('[rejected]') && error.stdout.includes('stale info'),
  )
  assert.equal(git('--git-dir=' + remote, 'rev-parse', 'refs/heads/demo'), git('rev-parse', 'HEAD'))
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

test('the pinned audit excludes build output and holds closed unmerged PRs', (t) => {
  const { root, wt, run, git } = fixture(t)
  const plugin =
    process.env.PSTACK_FIXTURE_PLUGIN ??
    join(
      JSON.parse(readFileSync(join(homedir(), '.config/t3-pstack/continuity-install.json'), 'utf8'))
        .backup,
      'codex',
    )
  const script = join(root, gitFiles[0])
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(join(plugin, gitFiles[0]), script)
  prepareGit(root)
  assert.throws(() => prepareGit(root))
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
  const audit = () =>
    run(
      bash,
      '--noprofile',
      '--norc',
      '-c',
      'origin() { echo "[]"; }; jq() { cat >/dev/null; echo "#42/closed"; }; source "$1" -b main',
      'audit',
      script.replaceAll('\\', '/'),
    )
      .split('\n')
      .at(-1)
      .split('\t')
  assert.equal(audit()[7], 'safe')
  git('-C', wt, 'commit', '--allow-empty', '-qm', 'unmerged')
  const row = audit()
  assert.equal(row[5], '#42/closed')
  assert.equal(row[7], 'review')
  mkdirSync(join(wt, 'dist'))
  for (const file of ['dist/a', 'dist/b', '.env']) writeFileSync(join(wt, file), 'unique')
  const dirty = audit()
  assert.equal(dirty[3], 'ignored:1')
  assert.equal(dirty[7], 'hold-ignored')
})
