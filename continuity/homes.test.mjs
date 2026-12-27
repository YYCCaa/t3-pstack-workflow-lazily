import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHome } from './homes.mjs'

for (const state of ['dirty', 'ahead', 'diverged', 'unchecked']) test('bootstrap keeps local work on ' + state + ' trunk', t => {
  const root = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const origin = join(root, 'backup'), repo = join(root, 'repo'), path = join(repo, 'worktrees/worker')
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()
  const commit = cwd => git(cwd, 'commit', '--allow-empty', '-qm', cwd)
  git(root, 'init', '-b', 'trunk', origin)
  commit(origin)
  git(root, 'clone', origin, repo)
  if (state !== 'ahead') commit(origin)
  if (state === 'dirty') writeFileSync(join(repo, 'notes'), 'keep')
  else if (state === 'unchecked') git(repo, 'switch', '-c', 'other')
  else commit(repo)
  const expected = git(state === 'unchecked' ? origin : repo, 'rev-parse', 'trunk')
  const note = createHome(repo, { path, branch: 'topic' })
  if (state !== 'unchecked') assert.match(note, new RegExp(state))
  assert.equal(git(repo, 'rev-parse', 'trunk'), expected)
  assert.equal(git(path, 'rev-parse', 'HEAD'), expected)
})

test('bootstrap never overwrites an ignored file', t => {
  const root = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const origin = join(root, 'backup'), repo = join(root, 'repo')
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()
  git(root, 'init', '-b', 'main', origin)
  writeFileSync(join(origin, '.gitignore'), '.env\n'); git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'one')
  git(root, 'clone', '-q', origin, repo)
  writeFileSync(join(origin, '.env'), 'theirs'); git(origin, 'add', '-f', '.env'); git(origin, 'commit', '-qm', 'two')
  writeFileSync(join(repo, '.env'), 'secret')
  assert.match(createHome(repo, { path: join(repo, 'worktrees/worker'), branch: 'topic' }), /could not update/)
  assert.equal(readFileSync(join(repo, '.env'), 'utf8'), 'secret')
})

test('without origin, registration never guesses between branches', t => {
  const repo = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-qb', 'trunk'); git('commit', '-q', '--allow-empty', '-m', 'one'); git('switch', '-qc', 'feature'); git('commit', '-q', '--allow-empty', '-m', 'two')
  const home = { path: join(repo, 'worktrees/worker'), branch: 'topic' }
  assert.throws(() => createHome(repo, home), /pstack\.main BRANCH/)
  git('config', 'pstack.main', 'trunk'); createHome(repo, home)
  assert.equal(git('rev-parse', 'topic'), git('rev-parse', 'trunk'))
})

test('empty repositories and bare projects register', t => {
  const root = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  const empty = join(root, 'empty'), origin = join(root, 'origin'), bare = join(root, 'bare')
  git(root, 'init', '-qb', 'main', empty)
  createHome(empty, { path: join(empty, '.audit/auditor/one') })
  assert.throws(() => createHome(empty, { path: join(empty, 'worktrees/one'), branch: 'topic' }), /no commits yet/)
  git(root, 'init', '-qb', 'main', origin); git(origin, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(empty, 'remote', 'add', 'origin', origin)
  createHome(empty, { path: join(empty, 'worktrees/one'), branch: 'topic' })
  assert.equal(git(join(empty, 'worktrees/one'), 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'HEAD'))
  git(root, 'clone', '-q', '--bare', origin, join(bare, '.git'))
  const path = join(bare, 'worktrees/one')
  createHome(bare, { path, branch: 'topic' })
  assert.equal(git(join(bare, 'main'), 'branch', '--show-current'), 'main')
  assert.match(git(bare, 'worktree', 'list', '--porcelain'), /locked Local main lives here/)
  mkdirSync(join(path, '.audit')); writeFileSync(join(path, '.audit/message'), 'text')
  assert.equal(git(path, 'status', '--porcelain'), '')
})
