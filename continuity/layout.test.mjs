import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { aim, choose, open, prune, sourceFolder } from './landing.mjs'
import { cli, lab } from './landing-fixture.mjs'

const ids = result => result.items.map(i => i.id)

test('a verdict is PASS or FAIL, and both carry notes', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['ready', l.file([])])
  const checks = [{ did: 'ran the change', saw: 'it works' }], row = { where: 'a.js', problem: 'no example yet' }
  const file = verdict => { writeFileSync(l.dir + '.json', JSON.stringify({ checks, answers: {}, ...verdict })); return ['verdict', l.dir + '.json'] }
  for (const [bad, why] of [[{ verdict: 'PASS+NOTES' }, /PASS or FAIL/], [{ verdict: 'PASS', findings: [row] }, /PASS cannot have any/], [{ verdict: 'FAIL', notes: [row] }, /FAIL needs findings/],
    [{ verdict: 'PASS', findings: [{ ...row, blocking: false }] }, /to notes/], [{ verdict: 'PASS', notes: ['later'] }, /where and problem/]])
    assert.match(l.tool(file(bad), 'reviewer').stderr, why)
  l.ok(file({ verdict: 'FAIL', findings: [row], notes: [row] }), 'reviewer')
  assert.match(l.tool(['--as', 'x', 'land', 'topic']).stderr, /^Expected/)
  assert.match(l.tool(['land', 'topic']).stderr, /filed FAIL/)
  l.ok(file({ verdict: 'PASS', notes: [row] }), 'reviewer')
  // As filed by an earlier version.
  const [folder] = readdirSync(join(l.dir, '.git/pstack/verdicts')), [name] = readdirSync(join(l.dir, '.git/pstack/verdicts', folder)), filed = join(l.dir, '.git/pstack/verdicts', folder, name)
  writeFileSync(filed, JSON.stringify({ ...JSON.parse(readFileSync(filed, 'utf8')), notes: undefined, findings: [{ ...row, blocking: false }] }))
  const [shown] = l.ok(['show', 'topic']).verdicts; assert.deepEqual([shown.findings, shown.notes], [[], [row]])
  assert.deepEqual(l.ok(['land', 'topic']).notes, [row])
})

const page = middle => '// top\n\n// one\n// ' + middle + '\n// three\n'
for (const [name, redo] of Object.entries({
  'squash, then rebase': l => { l.git('reset', '-q', '--soft', l.git('merge-base', 'main', 'topic')); l.git('commit', '-qm', 'squash'); l.tryGit('rebase', 'main'); l.put('lib.js', page('both')); l.git('add', 'lib.js'); l.git('rebase', '--continue') },
  'reset to main, then cherry-pick': (l, old) => { l.git('reset', '-q', '--hard', 'main'); l.ok(['check']); l.tryGit('cherry-pick', old); l.put('lib.js', page('both')); l.git('add', 'lib.js'); l.git('cherry-pick', '--continue') },
  'soft reset to main, which undoes main': l => { l.git('reset', '-q', '--soft', 'main'); l.git('commit', '-qm', 'squash') },
  'reset to main twice': (l, old) => { l.git('reset', '-q', '--hard', 'main'); l.git('reset', '-q', '--hard', old); l.git('reset', '-q', '--hard', 'main'); l.commit('lib.js', page('both'), 'again') },
  'a commit that Git refuses after the reset': l => {
    l.git('reset', '-q', '--hard', 'main'); l.put('lib.js', page('both')); l.git('add', 'lib.js')
    const lost = l.git('commit-tree', '-p', 'main', '-m', 'lost', l.git('write-tree'))
    const input = `start\nupdate refs/heads/topic ${lost}\nprepare\nabort\n`
    assert.equal(spawnSync('git', ['update-ref', '--stdin'], { cwd: l.dir, input }).status, 0)
    l.git('commit', '-qm', 'again')
  },
})) test('a branch keeps its conflicts and decisions after: ' + name, t => {
  const l = lab(t)
  l.commit('lib.js', page('two'), 'x\n\nContract: none'); l.landNow('idle')
  l.git('checkout', '-qb', 'topic', 'main'); const old = l.commit('lib.js', page('TOPIC'), 'topic\n\nContract: none')
  for (const _ of [1, 2]) l.ok(['decide', 'topic', 'The user wants this kept'])
  l.git('checkout', '-qb', 'other', 'main'); l.commit('lib.js', page('MAIN'), 'other\n\nContract: none'); l.landNow('other')
  l.git('checkout', '-q', 'topic')
  redo(l, old)
  const found = l.ok(['check'])
  assert.equal(found.upToDate, true)
  assert.deepEqual(ids(found), ['text:lib.js'])
  assert.deepEqual(found.decisions.map(d => d.decision), ['The user wants this kept'])
  l.git('checkout', '-qb', 'unrelated', 'main'); l.commit('z.js', 'z\n', 'z\n\nContract: none')
  assert.deepEqual(l.ok(['check']).decisions, [])
})

for (const [hooks, full = true] of [[undefined], ['.husky/_'], ['.git/company'], ['.git/company', false], ['.husky/_', false]]) test('layout gives local main its own locked folder' + (hooks ? ' and keeps project hooks in ' + hooks + (full ? ' by full path' : '') : ''), t => {
  const l = lab(t)
  if (hooks) {
    mkdirSync(join(l.dir, hooks), { recursive: true }); l.put(hooks + '/pre-commit', '#!/bin/sh\necho husky >> "$(git rev-parse --git-common-dir)/seen"\n'); chmodSync(join(l.dir, hooks, 'pre-commit'), 0o755)
    l.git('config', 'core.hooksPath', full ? join(l.dir, hooks) : hooks); l.ok(['install', 'main'])
  }
  l.git('checkout', '-q', '--detach'); assert.match(l.tool(['layout']).stderr, /Check out a branch/)
  writeFileSync(join(l.dir, '.git/info/exclude'), '/worktrees/\n/.audit/\n.env\n')
  l.git('worktree', 'add', '-q', '-b', 'topic', 'worktrees/topic', 'main')
  l.git('checkout', '-q', 'main'); l.put('.env', 'secret\n'); l.put('draft.txt', 'mine\n'); l.put('lib.js', 'edited\n')
  const before = l.git('status', '--porcelain')
  l.git('worktree', 'add', '-q', '--detach', 'inner', 'main')
  assert.match(l.tool(['layout']).stderr, /worktrees first: inner/)
  l.git('worktree', 'remove', 'inner')
  l.ok(['layout'])
  const main = join(l.dir, 'branches/main'), git = (...args) => l.git('-C', main, ...args)
  assert.deepEqual(readdirSync(l.dir).sort(), ['.git', 'branches', 'worktrees'])
  l.git('clone', '-q', '.', '.audit/clone'); assert.ok(existsSync(join(l.dir, '.audit/clone/lib.js'))); assert.equal(l.git('log', '-1', '--format=%s'), 'start'); rmSync(join(l.dir, '.audit'), { recursive: true, force: true })
  assert.equal(git('status', '--porcelain'), before)
  assert.equal(readFileSync(join(main, '.env'), 'utf8'), 'secret\n')
  assert.equal(git('branch', '--show-current'), 'main')
  assert.notEqual(l.tryGit('worktree', 'remove', '--force', 'branches/main').status, 0)
  l.git('worktree', 'prune'); assert.ok(existsSync(join(main, 'lib.js')))
  git('checkout', '-q', '--', 'lib.js'); if (hooks) { git('hook', 'run', 'pre-commit'); assert.match(readFileSync(join(l.dir, '.git/seen'), 'utf8'), /husky/); rmSync(join(l.dir, '.git/seen')) }
  const topic = join(l.dir, 'worktrees/topic'), run = (cwd, args, as = 'worker') => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...process.env, T3CODE_THREAD_ID: as } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
  const landOne = name => {
    writeFileSync(join(topic, name), 'x\n'); l.git('-C', topic, 'add', '.'); l.git('-C', topic, 'commit', '-qm', name + '\n\nContract: none')
    run(topic, ['ready', l.file([])]); run(topic, ['verdict', l.pass([])], 'reviewer'); return run(l.dir, ['land', 'topic'])
  }
  landOne('a.js'); assert.ok(existsSync(join(main, 'a.js')))
  if (hooks && full) assert.match(readFileSync(join(l.dir, '.git/seen'), 'utf8'), /husky/)
  assert.equal(readFileSync(join(main, 'draft.txt'), 'utf8'), 'mine\n')
  l.git('worktree', 'unlock', main); assert.equal(sourceFolder(aim(open(l.dir), 'main')), ''); assert.match(l.git('worktree', 'list', '--porcelain'), /locked A source branch lives here/)
  rmSync(main, { recursive: true, force: true }); mkdirSync(main)
  landOne('b.js'); assert.ok(existsSync(join(main, 'b.js')) && existsSync(join(main, 'lib.js')))
  assert.equal(run(l.dir, ['layout']).layout, slash(l.dir))
})

test('layout finishes after a crash at any step, and nothing lands until then', t => {
  for (let steps = 1; steps <= 5; steps++) {
    const l = lab(t), at = (...p) => join(l.dir, ...p)
    l.git('checkout', '-qb', 'topic', 'main'); l.commit('t.js', 't\n', 't\n\nContract: none'); l.ok(['ready', l.file([])]); l.ok(['verdict', l.pass([])], 'reviewer')
    l.git('checkout', '-q', 'main'); l.put('draft.txt', 'mine\n'); l.put('lib.js', 'edited\n')
    const before = l.git('status', '--porcelain'), raw = l.tryGit('status', '--porcelain', '-z', '--untracked-files=all').stdout
    // The same steps as the command, stopped after `steps` of them.
    const all = [
      () => { writeFileSync(at('.git/pstack/layout.json'), JSON.stringify({ to: 'branches/main', before: raw })); l.git('symbolic-ref', 'HEAD', 'refs/heads/unused') },
      () => l.git('worktree', 'add', '-q', '--no-checkout', '--lock', 'branches/main', 'main'),
      () => copyFileSync(at('.git/index'), at('.git/worktrees/main/index')),
      () => renameSync(at('lib.js'), at('branches/main/lib.js')),
      () => { renameSync(at('draft.txt'), at('branches/main/draft.txt')); l.git('config', 'core.bare', 'true') },
    ]
    for (const step of all.slice(0, steps)) step()
    assert.match(l.tool(['land', 'topic']).stderr, /half rearranged/, steps)
    assert.match(l.tryGit('update-ref', 'refs/heads/main', 'topic').stderr, /half rearranged/, steps)
    if (steps === 2) rmSync(at('.git/worktrees/main/HEAD'))
    if (steps === 4) {
      l.put('lib.js', 'made by a tool\n')
      assert.match(l.tool(['layout']).stderr, /exist in both .*lib\.js/s)
      assert.equal(readFileSync(at('branches/main/lib.js'), 'utf8'), 'edited\n'); rmSync(at('lib.js'))
    }
    l.ok(['layout'])
    assert.equal(l.git('-C', at('branches/main'), 'status', '--porcelain'), before, steps)
    assert.equal(readFileSync(at('branches/main/draft.txt'), 'utf8'), 'mine\n')
    l.git('-C', at('branches/main'), 'checkout', '-q', '--', 'lib.js'); l.ok(['land', 'topic']); assert.ok(existsSync(at('branches/main/t.js')))
  }
})

test('layout puts everything back when a folder is in use', { skip: process.platform !== 'win32' }, async t => {
  const l = lab(t), busy = join(l.dir, 'zz')
  l.git('checkout', '-q', 'main'); mkdirSync(busy); writeFileSync(join(busy, 'a.txt'), 'mine\n')
  const state = () => [readdirSync(l.dir).sort(), l.git('status', '--porcelain'), l.git('worktree', 'list'), readdirSync(join(l.dir, '.git/pstack')).includes('layout.json')]
  const before = state(), child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: busy })
  const gone = new Promise(done => child.on('exit', done))
  await new Promise(ready => child.stdout.once('data', ready))
  try { assert.match(l.tool(['layout']).stderr, /Nothing changed/); assert.deepEqual(state(), before) } finally { child.kill(); await gone }
  l.ok(['layout']); assert.equal(readFileSync(join(l.dir, 'branches/main/zz/a.txt'), 'utf8'), 'mine\n')
})

const slash = path => path.replaceAll('\\', '/')
test('layout stops at Git settings that the move may break, and names each one', t => {
  const l = lab(t), at = (...p) => slash(join(l.dir, ...p)), list = () => l.tryGit('config', '--list', '--show-origin').stdout
  l.git('checkout', '-q', 'main'); mkdirSync(at('mirrors')); l.put('team', '[user]\n\tname = Team\n'); l.put('.git/more', '[x]\n\tkey = ../b\n'); l.put('.git/plain', '[user]\n\tname = Team\n')
  l.git('config', 'extensions.worktreeConfig', 'true'); l.git('worktree', 'add', '-qb', 'topic', 'worktrees/topic', 'main')
  const clean = ['.git/config', '.git/config.worktree', '.git/worktrees/topic/config.worktree'].map(file => [at(file), existsSync(at(file)) ? readFileSync(at(file)) : '']), lines = []
  const home = slash(homedir()), tilde = at('team').startsWith(home + '/') ? [['core.excludesFile', '~' + at('team').slice(home.length)]] : []
  for (const [name, value, ...where] of [
    ['core.excludesFile', at('team')], ['core.excludesFile', join(l.dir, 'team')], ['core.excludesFile', at('team').replace(/^([a-z]):/i, (_, d) => '/' + d.toLowerCase())], ...tilde,
    ['core.excludesFile', '.git/team'], ['core.excludesFile', './.git/team'], ['core.excludesFile', at('.git/../team')], ['alias.a', '!cat ./.git/readme.txt'], ['alias.a', '!cd .. && ls'], ['alias.a', '!sh "' + at('team') + '"'], ['alias.a', '!cd ' + at() + ' && ls'],
    ['alias.a', '!ls worktrees'], ['include.path', '../team'], ['include.path', at('team')], ['include.path', join(l.dir, 'team')], ['include.path', 'more'], ['includeIf.gitdir:' + at('.git') + '.path', 'plain'], ['include.path', 'plain', '--worktree'],
    ['remote.r.url', 'mirrors'], ['remote.r.url', '../x.git'], ['remote.r.url', at('mirrors')], ['remote.r.url', 'file://' + at('mirrors')], ['remote.r.url', 'file:///' + at('mirrors')], ['remote.r.pushurl', './x'], ['url.../mirrors/.insteadOf', 'team:'], ['url.' + at('mirrors') + '/.insteadOf', 'team:'], ['url.' + at('..') + '/.insteadOf', 'up:'], ['remote.r.url', 'file://' + at('mirrors').replace('mirrors', '%6dirrors')],
    ['branch.main.remote', at('mirrors')], ['branch.main.remote', 'mirrors'], ['core.excludesFile', at('team').replace(/^[a-z]:/i, '')], ['core.excludesFile', at() + '-other/gone'], ['core.excludesFile', at('.git/more')], ['url.mirrors.insteadOf', 'near:'], ['alias.b', 'blame --ignore-revs-file lib.js'], ['diff.external', 'sh pretty.sh'],
    ['remote.r.url', at('mirrors'), '--worktree'], ['core.excludesFile', at('team'), '-C', 'worktrees/topic'],
  ]) {
    const [flag, folder] = where
    l.git(...(folder ? [flag, folder] : []), 'config', ...(flag ? ['--worktree'] : []), '--add', name, value); lines.push(value === 'more' ? 'x.key = ../b' : ' = ' + value)
  }
  const before = list(), said = l.tool(['layout']).stderr.trimEnd().split('\n')
  assert.match(said[0], /Nothing changed\. .*these Git settings/); assert.equal(said.length - 1, lines.length, said.join('\n')); assert.equal(list(), before); assert.ok(!existsSync(at('branches/main')))
  for (const line of lines) assert.ok(said.some(row => row.includes(line + ' (')), line)
  for (const [file, text] of clean) writeFileSync(file, text)
  // These keep their meaning.
  mkdirSync(l.dir + '-other'); t.after(() => rmSync(l.dir + '-other', { recursive: true, force: true })); l.git('init', '-q', '--bare', l.dir + '-other/one.git'); l.put('rules', '*.mine\n'); l.git('config', 'core.attributesFile', 'rules'); assert.match(l.tool(['layout']).stderr, /core\.attributesfile = rules/); rmSync(at('rules'))
  for (const [name, value] of [['include.path', 'plain'], ['alias.st', 'status'], ['core.whitespace', 'trailing-space,space-before-tab'], ['core.attributesFile', at() + '-other/one.git'], ['branch.main.remote', 'r'], ['branch.x.vscode-merge-base', 'origin/main'], ['credential.https://example.org/x.helper', 'store'], ['url.ssh://git@example.org/.insteadOf', 'gh:'],
    ['remote.r.url', at() + '-other/one.git'], ['remote.u.url', 'gh:x/y'], ['remote.s.url', 'git@example.org:worktrees/x.git'], ['remote.t.url', 'https://example.org/.git/worktrees'], ['branch.x.merge', 'refs/heads/worktrees/x']]) l.git('config', name, value)
  l.git('config', '--worktree', 'x.own', 'yes'); const log = l.git('reflog', '--format=%gs')
  l.ok(['layout'])
  assert.equal(l.git('-C', 'branches/main', 'config', 'x.own'), 'yes'); assert.equal(l.git('-C', 'branches/main', 'reflog', '--format=%gs'), log)
  for (const folder of ['.', 'branches/main', 'worktrees/topic']) { l.git('-C', folder, 'ls-remote', '-q', 'r'); assert.equal(l.git('-C', folder, 'config', 'user.name'), 'Team') }
})

test('layout keeps hooks in the default folder, in the project and outside it', t => {
  for (const where of ['default', 'inside', 'outside']) {
    const outside = where === 'outside'
    const l = lab(t), at = (...p) => join(l.dir, ...p), shared = outside ? l.dir + '-hooks' : at(where === 'default' ? '.git/hooks' : '.githooks'), origin = l.dir + '-origin.git'
    const seen = () => { const file = at('.git/seen'), text = existsSync(file) ? readFileSync(file, 'utf8') : ''; rmSync(file, { force: true }); return text }
    t.after(() => { for (const dir of [shared, origin]) rmSync(dir, { recursive: true, force: true }) }); mkdirSync(shared, { recursive: true }); l.git('init', '-q', '--bare', origin); l.git('remote', 'add', 'origin', origin); l.git('checkout', '-q', 'main')
    for (const name of where === 'default' ? ['pre-push'] : ['pre-push', 'reference-transaction']) { writeFileSync(join(shared, name), '#!/bin/sh\ntop=$(git rev-parse --show-toplevel) || exit 1\necho "' + name + ' $top" >> "$(git rev-parse --git-common-dir)/seen"\n'); chmodSync(join(shared, name), 0o755) }
    if (where !== 'default') l.git('config', 'core.hooksPath', outside ? '../' + shared.split(/[\\/]/).pop() : '.githooks'); l.ok(['install', 'main'])
    l.git('worktree', 'add', '-qb', 'topic', 'worktrees/topic', 'main'); l.git('push', '-q', 'origin', 'main'); assert.match(seen(), /pre-push/)
    l.ok(['layout']); seen()
    // From the project folder, by hand.
    if (where !== 'default') { l.git('push', '-q', 'origin', 'main:hand'); assert.match(seen(), /pre-push .*\/main\n/); l.git('branch', 'extra', 'main'); assert.match(seen(), /reference-transaction .*\/main\n/) }
    l.git('-C', 'branches/main', 'push', '-q', 'origin', 'main:again'); assert.match(seen(), /pre-push .*\/main\n/)
    const topic = at('worktrees/topic'), tool = (args, as = 'worker') => { const r = spawnSync(process.execPath, [cli, ...args], { cwd: topic, encoding: 'utf8', env: { ...process.env, T3CODE_THREAD_ID: as } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
    writeFileSync(join(topic, 'a.js'), 'a\n'); l.git('-C', topic, 'add', 'a.js'); l.git('-C', topic, 'commit', '-qm', 'a\n\nContract: none')
    tool(['ready', l.file([])]); tool(['verdict', l.pass([])], 'reviewer'); seen(); assert.equal(l.ok(['land', 'topic']).backup, 'pushed'); assert.match(seen(), /pre-push/)
  }
})

for (const way of ['../../.githooks', '../PROJECT/.githooks', 'LINK/.githooks', '../../.linked', '.inner']) test('layout stops at a hooks path that would lead nowhere: ' + way, t => {
  const l = lab(t), seen = () => { const file = join(l.dir, '.git/seen'), text = existsSync(file) ? readFileSync(file, 'utf8') : ''; rmSync(file, { force: true }); return text }
  const commit = name => { l.git('worktree', 'add', '-qb', name, 'worktrees/' + name, 'main'); l.git('-C', 'worktrees/' + name, 'commit', '-q', '--allow-empty', '-m', 'x'); assert.match(seen(), /ran/) }
  l.git('checkout', '-q', 'main'); mkdirSync(join(l.dir, '.githooks')); l.put('.githooks/pre-commit', '#!/bin/sh\necho ran >> "$(git rev-parse --git-common-dir)/seen"\n'); chmodSync(join(l.dir, '.githooks/pre-commit'), 0o755)
  const link = l.dir + '-link'; t.after(() => rmSync(link, { force: true, recursive: true })); if (way.startsWith('LINK')) symlinkSync(l.dir, link, 'junction')
  if (way === '.inner') { l.put('.git/info/exclude', '/.inner\n/worktrees/\n'); symlinkSync(join(l.dir, '.githooks'), join(l.dir, '.inner'), 'junction') }
  if (way.endsWith('.linked')) { renameSync(join(l.dir, '.githooks'), link); symlinkSync(link, join(l.dir, '.linked'), 'junction') }
  l.git('config', 'core.hooksPath', slash(way.replace('PROJECT', l.dir.split(/[\\/]/).pop()).replace('LINK', link))); l.ok(['install', 'main']); const far = way.startsWith('../P') || way === '.inner'; if (!far) commit('one')
  const said = l.tool(['layout']).stderr; assert.match(said, /Nothing changed\. The setting core\.hooksPath/); assert.ok(!existsSync(join(l.dir, 'branches/main')) && existsSync(join(l.dir, 'lib.js')))
  if (!far) { l.git('-C', 'worktrees/one', 'commit', '-q', '--allow-empty', '-m', 'still'); assert.match(seen(), /ran/) }
  l.git('config', 'core.hooksPath', /core\.hooksPath "([^"]+)"/.exec(said)[1]); l.ok(['layout'])
  l.git('-C', 'branches/main', 'hook', 'run', 'pre-commit'); assert.match(seen(), /ran/)
  if (!far) { l.git('-C', 'worktrees/one', 'commit', '-q', '--allow-empty', '-m', 'y'); assert.match(seen(), /ran/) }
  commit('two')
})

test('layout stops when another hook would answer to the same path', t => {
  const l = lab(t), root = join(l.dir, 'inner/child'), git = (...args) => l.git('-C', root, ...args), tool = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
  l.git('clone', '-q', '--branch', 'main', l.dir, root); git('remote', 'remove', 'origin')
  for (const [dir, text] of [[l.dir, 'exit 0'], [root, 'exit 1']]) { writeFileSync(join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\n' + text + '\n'); chmodSync(join(dir, '.git/hooks/pre-commit'), 0o755) }
  rmSync(join(l.dir, '.git/hooks/reference-transaction')); git('config', 'core.hooksPath', '../../.git/hooks'); assert.equal(tool('install', 'main').status, 0)
  assert.match(tool('layout').stderr, /same project hooks/); assert.ok(existsSync(join(root, 'lib.js')) && !existsSync(join(root, 'branches/main')))
  git('config', 'core.hooksPath', slash(join(l.dir, '.git/hooks'))); const again = tool('layout'); assert.equal(again.status, 0, again.stderr); git('-C', 'branches/main', 'hook', 'run', 'pre-commit')
})

test('project hooks have no say in the private refs of landing', t => {
  const l = lab(t); mkdirSync(join(l.dir, '.githooks')); l.put('.githooks/reference-transaction', '#!/bin/sh\nwhile read -r old new ref; do case $ref in refs/pstack/*) exit 1 ;; esac; done\n'); chmodSync(join(l.dir, '.githooks/reference-transaction'), 0o755)
  l.git('config', 'core.hooksPath', '.githooks'); l.ok(['install', 'main'])
  l.git('checkout', '-qb', 'draft', 'main'); const draft = l.commit('d.js', 'd\n', 'd'); l.git('reset', '-q', '--hard', 'main'); l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  l.landNow('topic'); assert.equal(l.main(), l.git('rev-parse', 'topic')); assert.equal(l.git('for-each-ref', 'refs/pstack'), '')
  l.git('gc', '-q', '--prune=now'); assert.equal(l.git('cat-file', '-t', draft), 'commit')
  l.git('checkout', '-q', 'draft'); l.commit('d.js', 'better\n', 'd'); l.ok(['check']); assert.match(l.git('for-each-ref', 'refs/pstack'), RegExp(draft))
  l.git('gc', '-q'); l.git('pack-refs', '--all'); assert.notEqual(l.tryGit('update-ref', 'refs/heads/main', 'draft').status, 0)
})

test('hooks with a name of their own still run after layout and a new registration', t => {
  const l = lab(t); l.git('checkout', '-q', 'main'); mkdirSync(join(l.dir, '.githooks')); l.put('.githooks/lint', '#!/bin/sh\necho linted\n'); l.put('.githooks/pre-commit', '#!/bin/sh\ngit hook run lint\n')
  l.git('add', '.githooks'); for (const name of ['lint', 'pre-commit']) { l.git('update-index', '--chmod=+x', '.githooks/' + name); chmodSync(join(l.dir, '.githooks', name), 0o755) }
  l.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'hooks'); l.git('config', 'core.hooksPath', '.githooks'); l.ok(['install', 'main'])
  l.ok(['layout']); l.git('worktree', 'add', '-qb', 'topic', 'worktrees/topic', 'main'); l.ok(['install', 'main'])
  for (const folder of ['branches/main', 'worktrees/topic']) assert.match(l.tryGit('-C', folder, 'hook', 'run', 'lint').stderr, /linted/)
  l.git('-C', 'worktrees/topic', 'commit', '-q', '--allow-empty', '-m', 'x')
  rmSync(join(l.dir, 'branches/main'), { recursive: true, force: true }); l.ok(['install', 'main']); sourceFolder(aim(open(l.dir), 'main'))
  for (const folder of ['branches/main', 'worktrees/topic']) assert.match(l.tryGit('-C', folder, 'hook', 'run', 'lint').stderr, /linted/)
})

test('a checkout of main with its own log setting can still land', t => {
  for (const value of ['yes', 'false']) {
    const l = lab(t); l.git('config', 'extensions.worktreeConfig', 'true'); l.git('worktree', 'add', '-q', 'worktrees/primary', 'main'); l.git('-C', 'worktrees/primary', 'config', '--worktree', 'core.logAllRefUpdates', value)
    l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.landNow('idle'); assert.equal(l.main(), l.git('rev-parse', 'idle'))
  }
})

test('project hooks have no say in making the main folder', t => {
  const l = lab(t), root = join(l.dir, '.audit/bare'); mkdirSync(join(root, 'hooks'), { recursive: true }); l.git('clone', '-q', '--bare', l.dir, join(root, '.git'))
  writeFileSync(join(root, 'hooks/reference-transaction'), '#!/bin/sh\nwhile read -r old new ref; do [ "$ref" != refs/heads/main ] || exit 1; done\n'); chmodSync(join(root, 'hooks/reference-transaction'), 0o755)
  l.git('-C', root, 'config', 'core.hooksPath', slash(join(root, 'hooks'))); const r = spawnSync(process.execPath, [cli, 'install', 'main'], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr)
  assert.equal(sourceFolder(aim(open(root), 'main')), ''); assert.ok(existsSync(join(root, 'branches/main/lib.js')))
})

test('a deleted checkout of main elsewhere makes way for the main folder', t => {
  const l = lab(t), root = join(l.dir, '.audit/bare'), git = (...args) => l.git('-C', root, ...args), tool = (...args) => { const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
  mkdirSync(root, { recursive: true }); l.git('clone', '-q', '--bare', l.dir, join(root, '.git')); git('worktree', 'add', '-q', 'checkouts/primary', 'main'); tool('install', 'main')
  sourceFolder(aim(open(root), 'main')); assert.ok(!existsSync(join(root, 'branches/main'))); assert.match(git('worktree', 'list', '--porcelain'), /locked A source branch lives here/)
  rmSync(join(root, 'checkouts'), { recursive: true, force: true }); git('worktree', 'prune')
  assert.equal(sourceFolder(aim(open(root), 'main')), ''); assert.ok(existsSync(join(root, 'branches/main/lib.js'))); assert.doesNotMatch(git('worktree', 'list'), /primary/)
})

test('the backup goes to the origin of the folder that lands', t => {
  const l = lab(t), at = (...p) => join(l.dir, ...p); l.git('config', 'extensions.worktreeConfig', 'true'); l.git('worktree', 'add', '-q', 'worktrees/primary', 'main')
  for (const [name, folder] of [['here', '.'], ['there', 'worktrees/primary']]) { l.git('init', '-q', '--bare', '.audit/' + name); l.git('-C', folder, 'config', '--worktree', 'remote.origin.url', at('.audit', name)) }
  l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.landNow('idle')
  assert.equal(l.git('--git-dir', '.audit/here', 'rev-parse', 'main'), l.main()); assert.notEqual(l.tryGit('--git-dir', '.audit/there', 'rev-parse', '-q', '--verify', 'main').status, 0)
})

test('a bare project keeps a relative origin and hooks next to it', t => {
  const l = lab(t), at = (...p) => join(l.dir, ...p), root = at('.audit/bare'), git = (...args) => l.git('-C', root, ...args)
  mkdirSync(root, { recursive: true }); l.git('clone', '-q', '--bare', l.dir, join(root, '.git')); l.git('init', '-q', '--bare', '.audit/origin.git'); mkdirSync(at('.audit/hooks'))
  writeFileSync(at('.audit/hooks/pre-push'), '#!/bin/sh\necho pushed >> "$(git rev-parse --git-common-dir)/seen"\n'); chmodSync(at('.audit/hooks/pre-push'), 0o755)
  git('remote', 'set-url', 'origin', '../origin.git'); git('config', 'core.hooksPath', '../hooks')
  const tool = (cwd, args, as = 'worker') => { const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...process.env, T3CODE_THREAD_ID: as } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
  tool(root, ['install', 'main']); choose(open(root), 'worker', 'main', 'use main'); sourceFolder(aim(open(root), 'main'))
  const land = name => {
    git('worktree', 'add', '-qb', name, 'worktrees/' + name, 'main'); const dir = join(root, 'worktrees', name)
    writeFileSync(join(dir, name), 'a\n'); l.git('-C', dir, 'add', name); l.git('-C', dir, 'commit', '-qm', 'a\n\nContract: none')
    tool(dir, ['ready', l.file([])]); tool(dir, ['verdict', l.pass([])], 'reviewer'); return tool(root, ['land', name]).backup
  }
  git('config', 'url.../.insteadOf', 'team:')
  for (const [name, url] of [['near', '../origin.git'], ['full', at('.audit/origin.git')], ['alias', 'team:origin.git'], ['both', '../origin.git']]) {
    git('remote', 'set-url', 'origin', url); if (name === 'both') git('remote', 'set-url', '--add', 'origin', at('.audit/origin.git'))
    assert.equal(land(name), 'pushed')
    assert.match(readFileSync(join(root, '.git/seen'), 'utf8'), /pushed/); rmSync(join(root, '.git/seen'))
  }
  // A project hook that refuses the push is obeyed.
  writeFileSync(at('.audit/hooks/pre-push'), '#!/bin/sh\nexit 1\n'); const before = l.git('--git-dir', '.audit/origin.git', 'rev-parse', 'main')
  assert.match(land('refused'), /FAILED/); assert.equal(l.git('--git-dir', '.audit/origin.git', 'rev-parse', 'main'), before)
})

test('two sessions restore the main folder together', async t => {
  const l = lab(t); l.git('checkout', '-q', 'main'); l.ok(['layout'])
  rmSync(join(l.dir, 'branches/main'), { recursive: true, force: true })
  const code = `import { aim, open, sourceFolder } from ${JSON.stringify(pathToFileURL(cli).href)}; sourceFolder(aim(open(process.cwd()), 'main'))`
  const codes = await Promise.all([1, 2, 3].map(() => new Promise(done => spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: l.dir }).on('exit', done))))
  assert.deepEqual(codes, [0, 0, 0]); assert.ok(existsSync(join(l.dir, 'branches/main/lib.js')))
})

test('layout undoes itself while Git settings are locked, follows settings per worktree and keeps staged changes', t => {
  const l = lab(t), at = (...p) => join(l.dir, ...p)
  l.git('checkout', '-q', 'main'); l.put('lib.js', 'staged\n'); l.git('add', 'lib.js'); l.put('lib.js', 'later\n')
  const state = () => [readdirSync(l.dir).sort(), l.git('status', '--porcelain'), l.git('show', ':lib.js'), l.git('worktree', 'list'), l.git('branch', '--show-current')]
  const before = state(), refused = why => { assert.match(l.tool(['layout']).stderr, why); assert.deepEqual(state(), before) }
  writeFileSync(at('.git/config.lock'), ''); refused(/Nothing changed/); rmSync(at('.git/config.lock'))
  l.git('config', 'extensions.worktreeConfig', 'true'); l.git('config', '--worktree', 'core.bare', 'false')
  l.ok(['layout']); assert.equal(l.git('-C', 'branches/main', 'status', '--porcelain'), before[1])
  // As if it was killed at the very end, and something changed before the next run.
  writeFileSync(at('.git/pstack/layout.json'), JSON.stringify({ to: 'branches/main', before: 'something else' })); l.put('branches/main/new.txt', 'mine\n')
  assert.match(l.tool(['layout']).stderr, /Nothing changed/)
  assert.equal(l.git('show', ':lib.js'), 'staged'); assert.equal(readFileSync(at('new.txt'), 'utf8'), 'mine\n')
})

test('layout accepts relative worktree links, a split index and an empty link, and a locked HEAD leaves no trace', t => {
  const l = lab(t), at = (...p) => join(l.dir, ...p)
  l.git('checkout', '-q', 'main'); l.put('lib.js', 'staged\n'); l.git('add', 'lib.js'); l.put('lib.js', 'later\n')
  l.git('config', 'worktree.useRelativePaths', 'true'); l.git('update-index', '--split-index')
  const before = l.git('status', '--porcelain')
  writeFileSync(at('.git/HEAD.lock'), ''); assert.match(l.tool(['layout']).stderr, /Nothing changed/); rmSync(at('.git/HEAD.lock'))
  assert.equal(existsSync(at('.git/pstack/layout.json')), false)
  // As if Git was killed while it wrote the link.
  writeFileSync(at('.git/pstack/layout.json'), JSON.stringify({ to: 'branches/main', before: l.tryGit('status', '--porcelain', '-z', '--untracked-files=all').stdout }))
  l.git('symbolic-ref', 'HEAD', 'refs/heads/unused'); l.git('worktree', 'add', '-q', '--no-checkout', '--lock', 'branches/main', 'main'); truncateSync(at('branches/main/.git'))
  l.ok(['layout'])
  assert.equal(l.git('-C', 'branches/main', 'status', '--porcelain'), before); assert.equal(l.git('-C', 'branches/main', 'show', ':lib.js'), 'staged')
  assert.equal(l.git('worktree', 'list').split('\n').length, 2)
  writeFileSync(at('.git/pstack/layout.json'), JSON.stringify({ to: 'branches/main', before: 'something else' })); assert.match(l.tool(['layout']).stderr, /Nothing changed/)
  assert.equal(l.git('status', '--porcelain'), before); assert.equal(l.git('show', ':lib.js'), 'staged')
})

const forward = l => l.git('merge', '-q', '--ff-only', 'base')
for (const [name, file, go, inherits] of [['another file', 'helper.js', forward, []], ['another file, without main in between', 'helper.js', null, []], ['the same file', 'lib.js', forward, ['The user wants this kept']],
  ['another file, with a rebase', 'helper.js', l => l.git('rebase', '-q', 'base'), []], ['another file, with a cherry-pick', 'helper.js', l => l.git('cherry-pick', '--ff', 'base'), []], ['another file and was fetched', 'helper.js', forward, []], ['another file and has a rebase word in its name', 'helper.js', l => { l.git('branch', '-m', 'base', 'fix/finish-signup'); l.git('merge', '-q', '--ff-only', 'fix/finish-signup'); l.git('branch', '-m', 'fix/finish-signup', 'base') }, []]])
  test('work moved onto a branch that changes ' + name + ' keeps its own history', t => {
    const fetched = name.endsWith('fetched'), l = lab(t), said = () => l.ok(['check']).decisions.map(d => d.decision)
    l.git('checkout', '-qb', 'topic', 'main'); const old = l.commit('lib.js', 'topic\n', 'topic\n\nContract: none'); l.ok(['decide', 'topic', 'The user wants this kept'])
    l.git('checkout', '-q', '--detach', 'main'); const base = l.commit(file, 'base\n', 'base\n\nContract: none')
    if (fetched) l.git('branch', 'base', base); else { l.git('checkout', '-qb', 'base', 'main'); l.commit(file, 'base\n', 'base again\n\nContract: none') }
    l.git('checkout', '-q', 'topic'); if (go) { l.git('reset', '-q', '--hard', 'main'); go(l) } else l.git('reset', '-q', '--hard', 'base')
    l.ok(['check'])
    if (l.tryGit('cherry-pick', old).status) { l.put('lib.js', 'both\n'); l.git('add', 'lib.js'); l.git('cherry-pick', '--continue') }
    assert.deepEqual(said(), ['The user wants this kept'])
    l.git('checkout', '-q', 'base'); assert.deepEqual(said(), inherits)
    l.landNow('base'); l.git('checkout', '-q', 'topic'); assert.deepEqual(said(), ['The user wants this kept'])
  })

test('a publishing branch without shared history stops nobody', t => {
  const l = lab(t); const orphan = text => l.git('commit-tree', '-m', text, l.git('rev-parse', 'main^{tree}'))
  l.git('branch', 'gh-pages', orphan('one')); l.ok(['install', 'main']); l.git('branch', '-f', 'gh-pages', orphan('two'))
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.landNow('topic'); assert.equal(l.main(), l.git('rev-parse', 'topic'))
  // It takes over a branch that changes the same file.
  l.git('checkout', '-qb', 'next', 'main'); l.commit('lib.js', 'next\n', 'next\n\nContract: none'); l.git('checkout', '-q', 'gh-pages'); l.git('reset', '-q', '--hard', 'main'); l.git('merge', '-q', '--ff-only', 'next')
  l.landNow('next'); assert.equal(l.main(), l.git('rev-parse', 'next'))
})

test('a commit title cannot pass for a move', t => {
  const l = lab(t); l.git('checkout', '-qb', 'topic', 'main'); l.commit('lib.js', 'topic\n', 'topic'); l.ok(['decide', 'topic', 'The user wants this kept'])
  for (const title of ['merge x: Fast-forward', 'rebase (finish): x onto ' + '0'.repeat(40)]) {
    l.git('reset', '-q', '--hard', 'main'); l.commit('other.js', title, title); assert.equal(l.ok(['check']).decisions.length, 1, title)
  }
})

test('a branch that took over its replacement starts fresh after landing', t => {
  const l = lab(t), said = () => l.ok(['check']).decisions.map(d => d.decision)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('lib.js', 'topic\n', 'topic\n\nContract: none'); l.ok(['decide', 'topic', 'The user wants this kept'])
  l.git('checkout', '-qb', 'redo', 'main'); l.commit('lib.js', 'better\n', 'better\n\nContract: none')
  l.git('checkout', '-q', 'topic'); l.git('reset', '-q', '--hard', 'redo'); assert.deepEqual(said(), ['The user wants this kept'])
  l.landNow('topic'); l.commit('z.js', 'z\n', 'z\n\nContract: none'); assert.deepEqual(said(), [])
})

test('an aborted move or a reused branch name passes nothing on', t => {
  const l = lab(t), decisions = branch => { l.git('checkout', '-q', branch); return l.ok(['check']).decisions.length }
  for (const name of ['topic', 'gone']) { l.git('checkout', '-qb', name, 'main'); l.commit(name + '.js', 'x\n', name + '\n\nContract: none'); l.ok(['decide', name, 'Keep ' + name]) }
  l.git('checkout', '-qb', 'other', 'main'); const other = l.commit('o.js', 'o\n', 'o\n\nContract: none')
  for (const name of ['topic', 'gone']) { l.git('checkout', '-q', name); l.git('reset', '-q', '--hard', 'main') }
  spawnSync('git', ['update-ref', '--stdin'], { cwd: l.dir, input: `start\nupdate refs/heads/topic ${other}\nprepare\nabort\n` })
  assert.equal(decisions('other'), 0); l.landNow('other')
  l.git('branch', '-qD', 'gone'); l.git('checkout', '-qb', 'gone', 'main'); l.commit('new.js', 'n\n', 'n\n\nContract: none')
  assert.equal(decisions('gone'), 0)
  l.git('gc', '-q'); l.git('checkout', '-q', 'topic'); l.commit('topic.js', 'again\n', 'again\n\nContract: none')
  assert.equal(decisions('topic'), 1)
})

// Another Windows program that has the file open.
async function hold(file, share, work) {
  const child = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${file}', 'Open', 'Read', '${share}'); 'open'; Start-Sleep 300`]), gone = new Promise(done => child.on('exit', done))
  await new Promise((ready, fail) => { child.stdout.once('data', ready); child.stderr.once('data', text => fail(Error(text))) })
  try { work() } finally { child.kill(); await gone }
}

// Each case acts on a branch `topic` that has a decision. `keeps` says whether its next commit must still list it.
const main = l => l.git('rev-parse', 'main'), reset = l => l.git('reset', '-q', '--hard', 'main')
const ask = (l, input) => assert.equal(spawnSync('git', ['update-ref', '--stdin'], { cwd: l.dir, input }).status, 0)
const recreate = l => { l.git('branch', '-qD', 'topic'); l.git('branch', 'topic', 'main') }
for (const [name, keeps, act] of [
  ['an aborted move to where it already is', 1, l => { reset(l); l.git('checkout', '-q', 'main'); ask(l, `start\nupdate refs/heads/topic ${main(l)}\nprepare\nabort\n`) }],
  ['a read-only check of the branch', 1, l => { reset(l); l.git('checkout', '-q', 'main'); ask(l, `verify refs/heads/topic ${main(l)}\n`) }],
  ['an aborted deletion', 1, l => { reset(l); l.git('checkout', '-q', 'main'); ask(l, 'start\ndelete refs/heads/topic\nprepare\nabort\n'); l.git('checkout', '-q', 'idle'); l.ok(['check']) }],
  ['switch -C on a packed branch', 1, l => { l.git('checkout', '-q', 'main'); l.git('pack-refs', '--all'); l.git('switch', '-qC', 'topic', 'main') }],
  ['branch -f on a packed branch', 1, l => { l.git('checkout', '-q', 'main'); l.git('pack-refs', '--all'); l.git('branch', '-f', 'topic', 'main') }],
  ['a rename after the reset', 1, l => { reset(l); l.git('branch', '-m', 'topic', 'moved'); l.git('branch', '-m', 'moved', 'topic') }],
  ['a rename after a check', 1, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); l.git('branch', '-m', 'topic', 'moved'); l.git('branch', '-m', 'moved', 'topic') }],
  ['a full cleanup by Git', 1, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); l.git('gc', '-q', '--prune=now') }],
  // Emptying the logs and deleting everything unused in one go is the only cleanup that takes the work too.
  ['emptying its log by hand', 1, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); l.git('reflog', 'expire', '--expire=now', '--all'); l.git('gc', '-q') }],
  ['Git shortening its log, then a rename', 1, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); l.git('reflog', 'expire', '--expire=now', '--all'); l.git('branch', '-m', 'topic', 'moved'); l.git('checkout', '-q', 'moved'); l.commit('b.js', 'x\n', 'x\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1); l.git('branch', '-m', 'moved', 'topic') }],
  ['reusing its name long before a cleanup', 0, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); const old = { ...process.env, GIT_COMMITTER_DATE: '2025-02-01T00:00:00Z' }
    l.git('branch', '-qD', 'topic'); assert.equal(spawnSync('git', ['branch', 'topic', 'main'], { cwd: l.dir, env: old }).status, 0); l.git('gc', '-q') }],
  ['recreating it with the same creation line', 0, l => {
    reset(l); l.git('checkout', '-q', 'idle'); const log = join(l.dir, '.git/logs/refs/heads/topic'), [born] = readFileSync(log, 'utf8').split('\n')
    l.ok(['check']); recreate(l); writeFileSync(log, born + '\n'); l.git('gc', '-q') }],
  ['deleting a packed branch', 0, l => { reset(l); l.git('checkout', '-q', 'main'); l.git('gc', '-q'); recreate(l) }],
  ['deleting it, then checking that it is gone', 0, l => { reset(l); l.git('checkout', '-q', 'main'); l.git('branch', '-qD', 'topic'); ask(l, `start\nverify refs/heads/topic ${'0'.repeat(40)}\nprepare\nabort\n`); l.git('branch', 'topic', 'main') }],
  ['deleting it after a check', 0, l => { reset(l); l.git('checkout', '-q', 'idle'); l.ok(['check']); recreate(l) }],
]) test(`a decision is ${keeps ? 'kept' : 'not passed on'} after ${name}`, t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default'])
  act(l)
  l.git('checkout', '-q', 'topic'); l.commit('b.js', 'b\n', 'b\n\nContract: none')
  assert.equal(l.ok(['check']).decisions.length, keeps)
})

test('history survives a deleted branch, a check inside an open update and a landing', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('lib.js', page('TOPIC'), 'topic\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default'])
  l.git('checkout', '-qb', 'other', 'main'); const other = l.commit('lib.js', page('MAIN'), 'other\n\nContract: none')
  // The rewrite is only in the log of a branch that is deleted before anyone runs check.
  l.git('checkout', '-q', 'topic'); l.git('commit', '-q', '--amend', '-m', 'reworded\n\nContract: none'); l.git('checkout', '-qb', 'next'); l.git('branch', '-qD', 'topic')
  assert.equal(l.ok(['check']).decisions.length, 1)
  l.git('reset', '-q', '--hard', 'main'); l.git('checkout', '-q', 'other')
  const hook = (phase, input) => assert.equal(spawnSync('git', ['-c', 'alias.run-gate=!.git/hooks/reference-transaction', 'run-gate', phase], { cwd: l.dir, input }).status, 0)
  const row = `${main(l)} ${other} refs/heads/next\n`
  hook('prepared', row); assert.equal(l.ok(['check']).decisions.length, 0); l.landNow('other'); hook('aborted', row)
  l.git('checkout', '-q', 'next'); l.git('reset', '-q', '--hard', 'main'); l.commit('lib.js', page('both'), 'again\n\nContract: none')
  assert.equal(l.ok(['check']).decisions.length, 1); l.landNow('next')
  // Landed work is finished. The next work on the same branch starts clean.
  l.commit('c.js', 'c\n', 'c\n\nContract: none'); const found = l.ok(['check']); assert.deepEqual([found.items, found.decisions], [[], []])
})

test('a move that Git logs but cannot make passes nothing on', { skip: process.platform !== 'win32' }, async t => {
  const l = lab(t), held = join(l.dir, '.git/refs/heads/topic')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default']); reset(l)
  l.git('checkout', '-qb', 'other', 'main'); l.commit('o.js', 'o\n', 'o\n\nContract: none')
  await hold(held, 'ReadWrite', () => assert.notEqual(l.tryGit('branch', '-f', 'topic', 'other').status, 0))
  assert.match(readFileSync(join(l.dir, '.git/logs/refs/heads/topic'), 'utf8').trimEnd().split('\n').at(-1), /Reset to other/)
  assert.deepEqual(l.ok(['check']).decisions, []); l.landNow('other')
  l.git('checkout', '-q', 'topic'); reset(l); l.commit('b.js', 'b\n', 'b\n\nContract: none')
  assert.equal(l.ok(['check']).decisions.length, 1)
  reset(l); l.git('checkout', '-qb', 'late', 'main'); l.commit('p.js', 'p\n', 'p\n\nContract: none')
  await hold(held, 'ReadWrite', () => assert.notEqual(l.tryGit('branch', '-f', 'topic', 'late').status, 0))
  l.git('pack-refs', '--all'); l.git('branch', '-qD', 'topic'); assert.deepEqual(l.ok(['check']).decisions, [])
})

test('cleaning up keeps an old decision while its branch moves on', t => {
  const l = lab(t), notes = join(l.dir, '.git/pstack/decisions')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default'])
  writeFileSync(notes, JSON.stringify({ ...JSON.parse(readFileSync(notes, 'utf8')), at: '2025-01-01T00:00:00Z' }) + '\n')
  const work = l.git('rev-parse', 'topic'), tips = [{ commit: main(l) }]
  for (const act of [() => l.git('cherry-pick', '--ff', work), () => l.git('reset', '-q', '--hard', work), () => l.commit('b.js', 'b\n', 'b\n\nContract: none')]) {
    reset(l); act(); prune(open(l.dir), [...tips]); assert.equal(l.ok(['check']).decisions.length, 1)
  }
  // The same while Git renames the branch: for a moment its log has neither name.
  reset(l); l.ok(['check']); l.git('checkout', '-q', 'idle')
  const refs = join(l.dir, '.git/refs/heads'), logs = join(l.dir, '.git/logs/refs')
  renameSync(join(logs, 'heads/topic'), join(logs, '.tmp-renamed-log')); renameSync(join(refs, 'topic'), join(refs, '../moving'))
  prune(open(l.dir), tips); prune(open(l.dir))
  renameSync(join(logs, '.tmp-renamed-log'), join(logs, 'heads/moved')); renameSync(join(refs, '../moving'), join(refs, 'moved'))
  l.git('checkout', '-q', 'moved'); l.commit('c.js', 'c\n', 'c\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1)
})

test('a refused rename puts its branch and log back', t => {
  const l = lab(t); l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default']); reset(l); l.git('checkout', '-q', 'idle')
  for (const before of [() => {}, () => l.git('pack-refs', '--all'), () => l.ok(['check'])]) { before(); assert.match(l.tryGit('branch', '-M', 'topic', 'main').stderr, /Kept topic/) }
  l.git('checkout', '-q', 'topic'); l.commit('b.js', 'b\n', 'b\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1)
})

for (const [name, flag, to, refuses] of [['the old name', '-m', 'moved', 'topic'], ['main', '-M', 'main', 'main'], ['another branch', '-M', 'other', 'other']]) test('a rename that a project hook refuses at ' + name + ' loses nothing', t => {
  const l = lab(t, '.git/hooks'), user = body => l.put('.git/hooks/reference-transaction.user', '#!/bin/sh\n' + body + '\nexit 0\n')
  l.git('branch', 'other', 'main'); l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default']); reset(l); l.git('checkout', '-q', 'idle')
  const branches = l.git('branch', '--list')
  user('if [ "$1" = prepared ] && grep -q " refs/heads/' + refuses + '$"; then exit 1; fi'); assert.notEqual(l.tryGit('branch', flag, 'topic', to).status, 0); user('')
  assert.equal(l.git('branch', '--list'), branches); assert.equal(existsSync(join(l.dir, '.git/logs/refs/.tmp-renamed-log')), false)
  l.git('checkout', '-q', 'topic'); l.commit('b.js', 'b\n', 'b\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1)
})

test('two refused renames in a row lose nothing', t => {
  const l = lab(t, '.git/hooks')
  l.git('branch', 'backup', 'main'); l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default']); reset(l); l.git('checkout', '-q', 'idle')
  // A project hook that protects backup and the branch that is checked out.
  l.put('.git/hooks/reference-transaction.user', '#!/bin/sh\n[ "$1" = prepared ] || exit 0\nhead=$(git symbolic-ref HEAD)\nwhile read -r old new ref; do case $new in *[!0]*) ;; *) [ "$ref" != refs/heads/backup ] && [ "$ref" != "$head" ] || exit 1 ;; esac; done\nexit 0\n')
  for (let i = 0; i < 2; i++) {
    l.git('checkout', '-q', 'idle'); assert.notEqual(l.tryGit('branch', '-M', 'topic', 'backup').status, 0)
    l.git('checkout', '-q', 'topic'); assert.notEqual(l.tryGit('branch', '-m', 'rework').status, 0)
  }
  l.commit('b.js', 'b\n', 'b\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1)
})

test('during a rename, other deletions and an unconfirmed last line change nothing', t => {
  const l = lab(t), logs = join(l.dir, '.git/logs/refs'), moving = join(logs, '.tmp-renamed-log')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default']); reset(l)
  l.git('branch', 'spare', 'main'); l.git('checkout', '-qb', 'other', 'main'); const other = l.commit('o.js', 'o\n', 'o\n\nContract: none')
  l.git('update-ref', 'refs/heads/spare', other); writeFileSync(join(logs, 'heads/spare'), '')
  // Git logged a move of topic to other, but could not make it.
  const log = readFileSync(join(logs, 'heads/topic'), 'utf8'), old = main(l); writeFileSync(join(logs, 'heads/topic'), log + old + ' ' + other + ' a <a@b> 1 +0000\tbranch: Reset to other\n')
  renameSync(join(logs, 'heads/topic'), moving); assert.deepEqual(l.ok(['check']).decisions, [])
  l.git('update-ref', '-d', 'refs/heads/topic'); assert.deepEqual(l.ok(['check']).decisions, [])
  l.git('branch', '-qD', 'spare'); assert.match(l.tryGit('update-ref', '-d', 'refs/heads/main').stderr, /Kept topic/)
  assert.notEqual(l.tryGit('rev-parse', '-q', '--verify', 'refs/heads/spare').status, 0)
  l.git('checkout', '-q', 'topic'); l.commit('b.js', 'b\n', 'b\n\nContract: none'); assert.equal(l.ok(['check']).decisions.length, 1)
})

test('a rename is recognised by its log, however long it takes and whatever happens next to it', t => {
  const l = lab(t), logs = join(l.dir, '.git/logs/refs'), read = name => readFileSync(join(logs, 'heads', name), 'utf8')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.git('checkout', '-q', 'idle')
  // Main has its own rename, right after another one that worked.
  const own = read('main'); l.git('branch', '-m', 'topic', 'moved')
  assert.match(l.tryGit('branch', '-m', 'main', 'newmain').stderr, /refused to delete or replace main/)
  assert.notEqual(l.tryGit('rev-parse', '-q', '--verify', 'refs/heads/topic').status, 0); assert.equal(read('main'), own)
  // The steps of git branch -M moved main, with a registration in between and a slow hook after it.
  const before = read('moved'), tip = l.git('rev-parse', 'moved')
  renameSync(join(logs, 'heads/moved'), join(logs, '.tmp-renamed-log')); l.ok(['install', 'main']); assert.equal(read('moved'), '')
  l.git('update-ref', '-d', 'refs/heads/moved')
  utimesSync(join(l.dir, '.git/pstack/renaming.json'), new Date(0), new Date(0))
  assert.match(l.tryGit('update-ref', '-d', 'refs/heads/main').stderr, /Kept moved/)
  assert.equal(l.git('rev-parse', 'moved'), tip); assert.equal(read('moved'), before); assert.equal(existsSync(join(logs, '.tmp-renamed-log')), false)
})

test('only a refused rename brings a branch back', t => {
  const l = lab(t), none = name => assert.notEqual(l.tryGit('rev-parse', '-q', '--verify', 'refs/heads/' + name).status, 0), refuse = () => assert.notEqual(l.tryGit('update-ref', '-d', 'refs/heads/main').status, 0)
  // As in a fresh bare clone.
  l.git('branch', 'topic', 'main'); l.git('branch', 'a/b', 'main'); l.git('pack-refs', '--all'); rmSync(join(l.dir, '.git/logs/refs/heads'), { recursive: true }); l.ok(['install', 'main'])
  l.git('branch', '-m', 'topic', 'moved'); refuse(); none('topic')
  l.git('branch', '-qD', 'moved'); refuse(); none('moved')
  assert.match(l.tryGit('branch', '-M', 'a/b', 'main').stderr, /Kept a\/b/); assert.equal(l.git('rev-parse', 'a/b'), main(l))
  for (const pack of [false, true]) {
    l.git('branch', 'topic', 'main'); if (pack) l.git('pack-refs', '--all')
    assert.notEqual(l.tryGit('branch', '-M', 'topic', 'main').status, 0); assert.equal(l.git('rev-parse', 'topic'), main(l))
    l.git('branch', '-qD', 'topic')
    l.git('branch', 'topic', 'main'); if (pack) l.git('pack-refs', '--all')
    l.git('branch', '-qD', 'topic'); assert.notEqual(l.tryGit('branch', '-D', 'main').status, 0)
    assert.notEqual(l.tryGit('rev-parse', '-q', '--verify', 'refs/heads/topic').status, 0)
  }
})

test('layout undoes itself while another program holds the hook settings', { skip: process.platform !== 'win32' }, async t => {
  for (const file of ['config.json', 'hooks/pre-commit']) {
    const l = lab(t), at = (...p) => join(l.dir, ...p)
    l.git('checkout', '-q', 'main'); mkdirSync(at('.husky/_'), { recursive: true }); l.put('.husky/_/pre-commit', '#!/bin/sh\necho husky >> "$(git rev-parse --git-common-dir)/seen"\n'); chmodSync(at('.husky/_/pre-commit'), 0o755)
    l.git('config', 'core.hooksPath', at('.husky/_')); l.ok(['install', 'main'])
    l.put('lib.js', 'staged\n'); l.git('add', 'lib.js'); l.put('lib.js', 'later\n')
    const state = () => [readdirSync(l.dir).sort(), l.git('status', '--porcelain'), l.git('show', ':lib.js'), l.git('branch', '--show-current'), readFileSync(at('.git/pstack/config.json'), 'utf8'), readFileSync(at('.git/pstack/hooks/pre-commit'), 'utf8'), existsSync(at('.git/pstack/layout.json'))]
    const before = state()
    await hold(at('.git/pstack', file), 'Read', () => assert.match(l.tool(['layout']).stderr, /Nothing changed/))
    assert.deepEqual(state(), before, file)
    l.ok(['layout']); l.git('-C', 'branches/main', 'commit', '-qm', 'x', '--dry-run'); assert.match(readFileSync(at('.git/pstack/hooks/pre-commit'), 'utf8'), /main\/\.husky/)
  }
})

test('registration keeps a wider log setting', t => {
  const l = lab(t); l.git('config', 'core.logAllRefUpdates', 'always'); l.git('config', '--unset', 'gc.refs/heads/*.reflogExpire')
  l.ok(['install', 'main']); assert.equal(l.git('config', 'core.logAllRefUpdates'), 'always'); assert.equal(l.git('config', 'gc.refs/heads/*.reflogExpire'), 'never')
})

test('layout ends cleanly while another program holds its journal', { skip: process.platform !== 'win32' }, async t => {
  const l = lab(t), at = (...p) => join(l.dir, ...p), journal = at('.git/pstack/layout.json')
  l.git('checkout', '-q', 'main'); l.put('lib.js', 'mine\n')
  const raw = l.tryGit('status', '--porcelain', '-z', '--untracked-files=all').stdout
  const during = work => { rmSync(at('.git/pstack/layout.done'), { force: true }); writeFileSync(journal, JSON.stringify({ to: 'branches/main', before: work ? raw : 'something else' })); return hold(journal, 'ReadWrite', work ?? (() => {
    assert.match(l.tool(['layout']).stderr, /Nothing changed/); assert.equal(existsSync(at('branches/main')), false); assert.match(l.tool(['layout']).stderr, /Another program holds/) })) }
  await during(); await during(() => { l.ok(['layout']); l.ok(['layout']); assert.deepEqual(open(l.dir).sources, ['main']); assert.equal(sourceFolder(aim(open(l.dir), 'main')), '') })
  l.ok(['layout']); assert.equal(readFileSync(at('branches/main/lib.js'), 'utf8'), 'mine\n')
  assert.deepEqual(readdirSync(at('.git/pstack')).filter(name => name.startsWith('layout')), [])
})

test('layout finishes while another program holds the old index', { skip: process.platform !== 'win32' }, async t => {
  const l = lab(t); l.git('checkout', '-q', 'main'); l.put('lib.js', 'staged\n'); l.git('add', 'lib.js')
  await hold(join(l.dir, '.git/index'), 'Read', () => l.ok(['layout']))
  assert.equal(l.git('-C', 'branches/main', 'show', ':lib.js'), 'staged'); assert.equal(existsSync(join(l.dir, '.git/pstack/layout.json')), false)
  l.ok(['layout']); assert.equal(existsSync(join(l.dir, '.git/index')), false)
})

test('a saved log counts once it is complete, or when its hook was killed', t => {
  const l = lab(t), saved = join(l.dir, '.git/pstack/gone.7')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'topic', 'Keep the default'])
  l.git('commit', '-q', '--amend', '-m', 'reworded\n\nContract: none'); l.git('checkout', '-qb', 'next')
  const log = readFileSync(join(l.dir, '.git/logs/refs/heads/topic'), 'utf8')
  l.git('branch', '-qD', 'topic'); for (const name of readdirSync(join(l.dir, '.git/pstack'))) if (name.startsWith('gone.')) rmSync(join(l.dir, '.git/pstack', name))
  writeFileSync(saved, '= refs/heads/topic\n' + log); assert.equal(l.ok(['check']).decisions.length, 0)
  const left = join(l.dir, '.git/pstack', readdirSync(join(l.dir, '.git/pstack')).find(name => name.startsWith('gone.')))
  utimesSync(left, new Date(0), new Date(0)); assert.equal(l.ok(['check']).decisions.length, 1); assert.equal(existsSync(left), false)
})
