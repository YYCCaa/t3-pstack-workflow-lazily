import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHome, listSources, needsPick, pickSource } from './homes.mjs'

const choose = (repo, branch = 'trunk', thread = 'chat') => pickSource(repo, { branch, thread, words: 'use ' + branch })

for (const state of ['dirty', 'ahead', 'diverged', 'unchecked', 'unreachable']) test('pick keeps local work on ' + state + ' trunk', t => {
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
  if (state === 'unreachable') git(repo, 'remote', 'set-url', 'origin', join(root, 'missing'))
  const behind = ['unchecked', 'dirty'].includes(state)
  const expected = git(behind ? origin : repo, 'rev-parse', 'trunk')
  const { notes } = choose(repo)
  if (behind) assert.match(notes.join(' '), /Brought in 1/)
  if (state === 'dirty') assert.equal(readFileSync(join(repo, 'notes'), 'utf8'), 'keep')
  if (state === 'diverged') assert.match(notes.join(' '), /merge.*worker|merging.*worker/)
  if (state === 'unreachable') assert.match(notes.join(' '), /Could not reach origin/)
  createHome(repo, { path, branch: 'topic' }, 'chat')
  assert.equal(git(path, 'rev-parse', '--symbolic-full-name', '@{u}'), 'refs/heads/trunk')
  assert.equal(git(repo, 'rev-parse', 'trunk'), expected)
  assert.equal(git(path, 'rev-parse', 'HEAD'), expected)
})

test('a pick never overwrites an ignored file', t => {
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
  assert.throws(() => choose(repo, 'main'), /could not bring/)
  assert.equal(readFileSync(join(repo, '.env'), 'utf8'), 'secret')
})

test('without origin, registration never guesses between branches', t => {
  const repo = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-qb', 'trunk'); git('commit', '-q', '--allow-empty', '-m', 'one'); git('switch', '-qc', 'feature'); git('commit', '-q', '--allow-empty', '-m', 'two')
  const home = { path: join(repo, 'worktrees/worker'), branch: 'topic' }
  assert.deepEqual(listSources(repo).branches.map(row => row.branch).sort(), ['feature', 'trunk'])
  git('config', 'pstack.main', 'feature')
  assert.throws(() => createHome(repo, home, 'chat'), /source BRANCH/)
  assert.deepEqual(choose(repo).notes, [])
  assert.throws(() => createHome(repo, home, 'other'), /source BRANCH/)
  createHome(repo, home, 'chat')
  assert.throws(() => choose(repo, 'topic'), /belongs to a worker/)
  assert.equal(listSources(repo).branches.some(row => row.branch === 'topic'), false)
  assert.equal(git('rev-parse', 'topic'), git('rev-parse', 'trunk'))
})

test('empty repositories and bare projects register', t => {
  const root = mkdtempSync(join(tmpdir(), 'homes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=a@b', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  const empty = join(root, 'empty'), origin = join(root, 'origin'), bare = join(root, 'bare')
  git(root, 'init', '-qb', 'main', empty)
  assert.equal(needsPick(root, 'implementation', 'chat'), false)
  assert.equal(needsPick(empty, 'implementation', 'chat'), false)
  createHome(empty, { path: join(empty, '.audit/auditor/one') })
  assert.throws(() => createHome(empty, { path: join(empty, 'worktrees/one'), branch: 'topic' }), /no commits yet/)
  git(root, 'init', '-qb', 'main', origin); git(origin, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(empty, 'remote', 'add', 'origin', origin)
  choose(empty, 'main')
  createHome(empty, { path: join(empty, 'worktrees/one'), branch: 'topic' }, 'chat')
  assert.equal(git(join(empty, 'worktrees/one'), 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'HEAD'))
  git(root, 'clone', '-q', '--bare', origin, join(bare, '.git'))
  const path = join(bare, 'worktrees/one')
  choose(bare, 'main')
  createHome(bare, { path, branch: 'topic' }, 'chat')
  assert.doesNotMatch(readFileSync(join(bare, '.git/info/exclude'), 'utf8'), /\/branches\//)
  assert.equal(git(join(bare, 'branches/main'), 'branch', '--show-current'), 'main')
  assert.match(git(bare, 'worktree', 'list', '--porcelain'), /locked A source branch lives here/)
  mkdirSync(join(path, '.audit')); writeFileSync(join(path, '.audit/message'), 'text')
  assert.equal(git(path, 'status', '--porcelain'), '')
})
