import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createHome, listSources, pickSource } from './homes.mjs'
import { lab } from './landing-fixture.mjs'
import { aim, choose, install, open, picked, release } from './landing.mjs'

function pair(t) {
  const l = lab(t)
  l.git('branch', 'demo/integration', 'main')
  install(l.dir, 'demo/integration')
  choose(open(l.dir), 'second', 'demo/integration')
  return l
}

test('two sources with identical files need separate PASSes and the right chat', t => {
  const l = pair(t)
  l.git('checkout', '-qb', 'first', '--track', 'main')
  const head = l.commit('change', 'one', 'work\n\nContract: none')
  l.ok(['ready', l.file([])])
  l.ok(['verdict', l.pass([])], 'reviewer')
  l.git('checkout', '-qb', 'other', '--track', 'demo/integration')
  l.git('reset', '-q', '--hard', head)
  assert.equal(l.ok(['check']).source, 'demo/integration')
  assert.match(l.tool(['land', 'other']).stderr, /this chat works on main/)
  assert.match(l.tool(['land', 'other'], 'second').stderr, /never filed/)
  l.ok(['ready', l.file([])], 'builder')
  assert.deepEqual(l.ok(['show', 'other']).verdicts, [])
  assert.match(l.tryGit('update-ref', 'refs/heads/demo/integration', head).stderr, /no reviewer/)
  assert.match(l.tool(['verdict', l.pass([])], 'reviewer').stderr, /several source branches/)
  l.ok(['verdict', l.pass([]), '--source', 'demo/integration'], 'reviewer')
  assert.equal(l.ok(['land', 'other'], 'second').on, 'demo/integration')
  assert.notEqual(l.main(), head)
  assert.equal(l.ok(['land', 'first']).main, head)
})

test('a deleted worker log carries history and decisions only on its source', t => {
  const l = pair(t)
  l.git('checkout', '-qb', 'topic', '--track', 'demo/integration')
  l.commit('file', 'one', 'one')
  l.ok(['decide', 'topic', 'Keep the first version'])
  l.git('commit', '-q', '--amend', '-m', 'two')
  l.git('checkout', '-qb', 'next', '--track', 'demo/integration')
  l.git('reset', '-q', '--hard', 'topic')
  l.git('branch', '-qD', 'topic')
  assert.equal(l.ok(['check']).decisions[0].decision, 'Keep the first version')
  l.git('checkout', '-qb', 'copy', '--track', 'main')
  l.git('reset', '-q', '--hard', 'next')
  assert.deepEqual(l.ok(['check']).decisions, [])
  l.ok(['decide', 'copy', 'Only for the other source'])
  l.git('checkout', '-q', 'next')
  assert.equal(l.ok(['check']).decisions.length, 1)
})

test('release clears only that source and requires a terminal like override', t => {
  const l = pair(t)
  for (const args of [['release', 'main'], ['override', 'idle', 'my reason', '--source', 'main']])
    assert.match(l.tool(args).stderr, /own terminal/)
  release(aim(open(l.dir), 'main'))
  const head = l.commit('new', 'text', 'move')
  l.git('update-ref', 'refs/heads/main', head)
  assert.match(l.tryGit('update-ref', 'refs/heads/demo/integration', head).stderr, /gate refused/)
  assert.equal(picked(open(l.dir), 'second'), 'demo/integration')
  install(l.dir, 'main')
  assert.equal(picked(open(l.dir), 'worker'), undefined)
})

test('an old config keeps the last reviewed commit, old records and outstanding worker', t => {
  const l = lab(t), at = name => join(l.dir, '.git/pstack', name)
  l.git('checkout', '-qb', 't3/old-worker', 'main')
  const head = l.commit('new', 'text', 'work\n\nContract: none')
  const base = l.main(), tree = l.git('rev-parse', 'HEAD^{tree}'), key = base + '-' + tree
  writeFileSync(at('config.json'), JSON.stringify({ main: 'main' }))
  renameSync(at('last/main'), at('main'))
  writeFileSync(at('ready/' + key + '.json'), JSON.stringify({ branch: 't3/old-worker', head, base, tree, items: [], before: [], workers: ['worker'] }))
  writeFileSync(at('decisions'), JSON.stringify({ head, decision: 'Keep old answer' }) + '\n')
  l.git('branch', 'second', 'main')
  install(l.dir, 'second')
  assert.equal(l.git('rev-parse', '--symbolic-full-name', '@{u}'), 'refs/heads/main')
  assert.equal(l.ok(['check']).decisions[0].decision, 'Keep old answer')
  assert.equal(l.ok(['show', 't3/old-worker']).source, 'main')
  assert.match(l.tryGit('update-ref', 'refs/heads/main', head).stderr, /no reviewer/)
  l.ok(['verdict', l.pass([])], 'reviewer')
  assert.equal(l.ok(['land', 't3/old-worker']).main, head)
})

test('backup uses the configured upstream name on a different remote', t => {
  const l = lab(t)
  l.git('init', '--bare', '-q', '.git/backup')
  l.git('remote', 'add', 'team', join(l.dir, '.git/backup'))
  l.git('config', 'push.default', 'upstream')
  l.git('config', 'branch.main.remote', 'team')
  l.git('config', 'branch.main.merge', 'refs/heads/published')
  const head = l.commit('new', 'content', 'work\n\nContract: none')
  assert.equal(l.landNow('idle').backup, 'pushed')
  assert.equal(l.git('--git-dir=.git/backup', 'rev-parse', 'published'), head)
  assert.notEqual(l.tryGit('--git-dir=.git/backup', 'rev-parse', '--verify', 'main').status, 0)
})

test('layout converts demo/integration without main and preserves project instructions', t => {
  const l = lab(t)
  release(aim(open(l.dir), 'main'))
  l.git('branch', '-D', 'main')
  l.git('branch', '-m', 'demo/integration')
  l.put('AGENTS.md', 'project instructions')
  mkdirSync(join(l.dir, 'branches'))
  l.put('branches/notes', 'untracked')
  l.ok(['layout'])
  l.ok(['layout'])
  assert.equal(l.git('rev-parse', '--is-bare-repository'), 'true')
  assert.equal(l.git('-C', 'branches/demo/integration', 'branch', '--show-current'), 'demo/integration')
  assert.match(l.git('worktree', 'list', '--porcelain'), /locked A source branch/)
  const read = path => readFileSync(join(l.dir, path), 'utf8')
  assert.equal(read('branches/demo/integration/branches/notes'), 'untracked')
  assert.equal(read('branches/demo/integration/AGENTS.md'), 'project instructions')
  assert.match(read('AGENTS.md'), /branches\/.*source branch/)
})

test('layout moves an old main folder once, preserving its files and lock', t => {
  const l = lab(t)
  l.git('checkout', '-q', 'main')
  l.ok(['layout'])
  l.git('worktree', 'move', '--force', '--force', 'branches/main', 'main')
  l.put('main/notes', 'mine')
  l.ok(['layout'])
  l.ok(['layout'])
  assert.equal(existsSync(join(l.dir, 'main')), false)
  assert.equal(readFileSync(join(l.dir, 'branches/main/notes'), 'utf8'), 'mine')
  assert.match(l.git('worktree', 'list', '--porcelain'), /locked A source branch/)
})

const pick = (l, branch, from) => pickSource(l.dir, { branch, from, thread: 'worker' })

test('a pick stores the Git spelling once and lands despite a same-name tag', t => {
  const l = lab(t), base = l.main()
  l.git('checkout', '-q', 'main')
  const tag = l.git('commit-tree', 'HEAD^{tree}', '-m', 'tag')
  l.git('tag', 'main', tag)
  assert.equal(listSources(l.dir).checkedOut, 'main')
  assert.equal(pick(l, 'Main').source, 'main')
  assert.equal(picked(open(l.dir), 'worker'), 'main')
  assert.equal(pick(l, 'main').tip, base)
  assert.deepEqual(open(l.dir).sources, ['main'])
  assert.equal(pick(l, 'topic', 'main').tip, base)
  pick(l, 'main')
  l.git('checkout', '-q', 'idle')
  l.git('branch', '--set-upstream-to=refs/heads/main', 'idle')
  const head = l.commit('more', 'content', 'work\n\nContract: none')
  assert.equal(l.landNow('idle').main, head)
  l.git('switch', 'main')
  l.ok(['layout'])
  assert.equal(l.git('-C', 'branches/main', 'symbolic-ref', 'HEAD'), 'refs/heads/main')
  const home = { path: join(l.dir, 'worktrees/new'), branch: 't3/new' }
  createHome(l.dir, home, 'worker')
  const git = (...args) => l.git('-C', home.path, ...args)
  assert.equal(git('rev-parse', 'HEAD'), head)
  git('branch', '--unset-upstream')
  createHome(l.dir, home, 'worker')
  assert.equal(git('rev-parse', '--symbolic-full-name', '@{u}'), 'refs/heads/main')
  assert.equal(l.git('rev-parse', 'refs/tags/main'), tag)
  assert.equal(l.git('rev-parse', 'refs/heads/main'), head)
})

test('branches differing only in case require exact spelling', t => {
  const l = lab(t)
  l.git('branch', 'Mixed')
  l.git('pack-refs', '--all')
  l.git('branch', 'mixed')
  assert.throws(() => pick(l, 'MIXED'), /exact spelling/)
  assert.equal(pick(l, 'mixed').source, 'mixed')
})

test('source list and pick reject a subfolder of a Git project alike', t => {
  const l = lab(t)
  const dir = join(l.dir, 'sub')
  mkdirSync(dir)
  for (const action of [() => listSources(dir), () => pick({ dir }, 'main')])
    assert.throws(action, /requires a Git repository at the T3 project root/)
})

function team(t) {
  const l = lab(t)
  l.git('init', '--bare', '-q', '.git/team')
  l.git('remote', 'add', 'team', join(l.dir, '.git/team'))
  l.git('push', '-q', 'team', 'refs/heads/main:refs/heads/main')
  return l
}

for (const setting of ['remote.pushDefault', 'branch.main.pushRemote']) test('fork pulls from team and backs up to origin with ' + setting, t => {
  const l = team(t)
  l.git('init', '--bare', '-q', '.git/fork')
  l.git('remote', 'add', 'origin', join(l.dir, '.git/fork'))
  l.git('branch', '--set-upstream-to=team/main', 'main')
  l.git('config', setting, 'origin')
  if (setting === 'remote.pushDefault') {
    l.git('config', 'push.default', 'current')
    l.git('push', '-q', 'origin', 'refs/heads/main:refs/heads/main')
    assert.equal(l.git('rev-parse', '--symbolic-full-name', 'main@{push}'), 'refs/remotes/origin/main')
  } else {
    l.git('config', 'remote.pushDefault', 'team')
    l.git('config', 'push.default', 'simple')
    assert.notEqual(l.tryGit('rev-parse', '--verify', 'refs/remotes/origin/main').status, 0)
  }
  const incoming = l.commit('published', 'one', 'external')
  l.git('push', '-q', 'team', 'HEAD:refs/heads/main')
  assert.equal(pick(l, 'main').tip, incoming)
  const head = l.commit('new', 'content', 'work\n\nContract: none')
  assert.equal(l.landNow('idle').backup, 'pushed')
  assert.equal(l.git('--git-dir=.git/team', 'rev-parse', 'refs/heads/main'), incoming)
  assert.equal(l.git('--git-dir=.git/fork', 'rev-parse', 'refs/heads/main'), head)
})

test('a remote-tracking worker belongs to the only source', t => {
  const l = team(t)
  l.git('branch', '--set-upstream-to=team/main', 'idle')
  assert.equal(l.ok(['check']).source, 'main')
})

for (const mode of ['simple', 'upstream', 'refspec']) test('incoming commits and backup agree for feature tracking team/main with ' + mode, t => {
  const l = team(t), base = l.main()
  l.git('branch', '--track', 'feature', 'team/main')
  l.git('config', 'push.default', mode === 'upstream' ? 'upstream' : 'simple')
  if (mode === 'refspec') l.git('config', 'remote.team.push', 'refs/heads/feature:refs/heads/main')
  const newer = l.commit('published', 'one', 'external')
  l.git('push', '-q', 'team', 'HEAD:refs/heads/main')
  const { tip, notes } = pick(l, 'feature')
  assert.equal(tip, mode === 'simple' ? base : newer)
  if (mode === 'simple') assert.match(notes.join(' '), /team\/main.*0 ahead.*1 behind.*team\/feature/)
  l.git('checkout', '-qb', 'builder', '--track', 'refs/heads/feature')
  const head = l.commit('new', 'content', 'work\n\nContract: none')
  assert.equal(l.landNow('builder').backup, 'pushed')
  const remote = branch => l.git('--git-dir=.git/team', 'rev-parse', 'refs/heads/' + branch)
  assert.equal(remote('main'), mode === 'simple' ? newer : head)
  if (mode === 'simple') assert.equal(remote('feature'), head)
})

test('pick warns before backup recreates a vanished remote branch', t => {
  const l = team(t)
  l.git('branch', '--set-upstream-to=team/main', 'main')
  l.git('--git-dir=.git/team', 'update-ref', '-d', 'refs/heads/main')
  assert.match(pick(l, 'main').notes.join(' '), /team\/main.*missing.*backup.*recreate/i)
})

test('an unreachable origin still supplies a previously fetched branch', t => {
  const l = team(t)
  l.git('remote', 'rename', 'team', 'origin')
  l.git('push', '-q', 'origin', 'HEAD:refs/heads/Release/V1')
  l.git('remote', 'set-url', 'origin', join(l.dir, 'gone'))
  const { source, tip, notes } = pick(l, 'release/v1')
  assert.equal(source, 'Release/V1')
  assert.equal(tip, l.main())
  assert.match(notes.join(' '), /Could not reach origin/)
})

test('layout repairs the project hook after a crash just after moving main', t => {
  const l = lab(t, '.husky')
  l.git('checkout', '-q', 'main')
  l.ok(['layout'])
  l.git('worktree', 'move', '--force', '--force', 'branches/main', 'main')
  l.git('config', 'core.hooksPath', join(l.dir, 'main/.husky'))
  install(l.dir)
  l.git('worktree', 'move', '--force', '--force', 'main', 'branches/main')
  l.ok(['layout'])
  l.put('branches/main/seen', '')
  l.git('update-ref', 'refs/heads/probe', 'HEAD')
  assert.match(readFileSync(join(l.dir, 'branches/main/seen'), 'utf8'), /reference-transaction prepared/)
})
