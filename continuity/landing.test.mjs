import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, chmodSync, existsSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { open, override } from './landing.mjs'

const cli = fileURLToPath(new URL('./landing.mjs', import.meta.url))
function lab(t, hooks) {
  const dir = mkdtempSync(join(tmpdir(), 'landing-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b', GIT_EDITOR: 'true', T3CODE_THREAD_ID: 'worker' }
  const run = (exe, args, extra) => spawnSync(exe, args, { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' })
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, args.join(' ') + '\n' + r.stderr); return r.stdout.trim() }
  const tryGit = (...args) => run('git', args)
  const tool = (args, as = 'worker') => run(process.execPath, [cli, ...args], { T3CODE_THREAD_ID: as })
  const ok = (args, as) => { const r = tool(args, as); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
  const put = (file, text) => writeFileSync(join(dir, file), text)
  const commit = (file, text, message) => { put(file, text); git('add', file); git('commit', '-qm', message); return git('rev-parse', 'HEAD') }
  git('init', '-qb', 'main')
  commit('lib.js', '// top\n\n// one\n// two\n// three\n\nexport function wrap(text) {\n  return text\n}\n', 'start')
  git('checkout', '-qb', 'idle')
  if (hooks) {
    if (hooks !== '.git/hooks') git('config', 'core.hooksPath', hooks)
    mkdirSync(join(dir, hooks), { recursive: true })
    for (const name of ['pre-commit', 'reference-transaction']) {
      put(hooks + '/' + name, '#!/bin/sh\necho "' + name + ' $*" >> seen\ncat >> seen\n')
      chmodSync(join(dir, hooks, name), 0o755)
    }
  }
  ok(['install', 'main'])
  const answers = items => Object.fromEntries(items.map(i => [i.id, 'handled this one']))
  const file = (items, tests = ['git --version']) => { put('../' + dir.split(/[\\/]/).pop() + '.json', JSON.stringify({ answers: answers(items), tests })); return join(dir, '../' + dir.split(/[\\/]/).pop() + '.json') }
  t.after(() => rmSync(dir + '.json', { force: true }))
  const pass = (items, verdict = 'PASS') => { writeFileSync(dir + '.json', JSON.stringify({ verdict, checks: [{ did: 'ran the change', saw: 'it works' }],
    findings: verdict === 'FAIL' ? [{ where: 'lib.js', problem: 'returns nothing', blocking: true }] : [], answers: answers(items) })); return dir + '.json' }
  const landNow = branch => { git('checkout', '-q', branch); const { items } = ok(['check']); ok(['ready', file(items)]); ok(['verdict', pass(items)], 'reviewer'); return ok(['land', branch]) }
  return { dir, git, tryGit, tool, ok, put, commit, file, pass, landNow, main: () => git('rev-parse', 'main') }
}
const ids = result => result.items.map(i => i.id)

test('main accepts only files a different agent passed against current main', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main')
  const start = l.main()
  l.commit('a.js', 'a\n', 'add a\n\nContract: none')
  for (const args of [['push', '-q', '.', 'topic:main'], ['push', '--no-verify', '-q', '.', 'topic:main'], ['branch', '-f', 'main', 'topic'], ['update-ref', 'refs/heads/main', 'topic']])
    assert.notEqual(l.tryGit(...args).status, 0, args.join(' '))
  l.ok(['ready', l.file([])])
  assert.match(l.tool(['land', 'topic']).stderr, /no reviewer has passed/)
  assert.match(l.tool(['verdict', l.pass([])], 'worker').stderr, /cannot review/)
  l.ok(['verdict', l.pass([], 'FAIL')], 'one')
  l.ok(['verdict', l.pass([])], 'two')
  assert.match(l.tool(['land', 'topic']).stderr, /one filed FAIL/)
  l.ok(['verdict', l.pass([])], 'one')
  assert.equal(l.main(), start)
  assert.equal(l.ok(['land', 'topic']).main, l.git('rev-parse', 'topic'))
})

test('a pass does not survive an edit or a move of main', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'one', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  l.git('checkout', '-qb', 'two', 'main'); l.commit('b.js', 'b\n', 'b\n\nContract: none')
  l.ok(['ready', l.file([])]); l.ok(['verdict', l.pass([])], 'reviewer')
  l.landNow('one')
  assert.match(l.tool(['land', 'two']).stderr, /not built on current main/)
  l.git('checkout', '-q', 'two'); l.git('rebase', '-q', 'main')
  assert.match(l.tool(['land', 'two']).stderr, /never filed/)
  l.landNow('two')
  l.git('checkout', '-qb', 'three', 'main'); l.commit('c.js', 'c\n', 'c\n\nContract: none')
  l.ok(['ready', l.file([])]); l.ok(['verdict', l.pass([])], 'reviewer')
  l.commit('c.js', 'changed\n', 'late edit')
  assert.match(l.tool(['land', 'three']).stderr, /never filed/)
})

test('conflicts stay on record after a rebase hides them', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main')
  l.commit('use.js', "import { wrap } from './lib.js'\nexport const shout = wrap('x')\n", 'use wrap\n\nContract: none')
  l.commit('lib.js', 'function formatItem() {}\n' + readFileSync(join(l.dir, 'lib.js'), 'utf8'), 'format')
  l.git('checkout', '-qb', 'other', 'main')
  const landed = l.commit('lib.js', '// top\n\n// one\n// two\n// three\n\nexport function boxWrap(text) {\n  return text\n}\nfunction formatItem(a) {}\n', 'rename\n\nContract: `shout` callers get text in a box, and `wrap` is now\n  `boxWrap`.')
  l.landNow('other')
  l.git('checkout', '-q', 'topic'); l.git('rebase', '-q', 'main')
  const found = l.ok(['check'])
  assert.deepEqual(ids(found).sort(), ['both:lib.js', 'gone:wrap', 'meaning:' + landed.slice(0, 8), 'new:formatItem'])
  assert.match(found.items.find(i => i.id.startsWith('meaning')).ask, /in a box, and `wrap` is now `boxWrap`/)
  const partial = l.file(found.items.filter(i => i.id !== 'gone:wrap'))
  assert.match(l.tool(['ready', partial]).stderr, /Missing: gone:wrap/)
  l.ok(['ready', l.file(found.items)])
  assert.equal(l.ok(['show', 'topic']).before.length, 1)
  assert.match(l.tool(['verdict', l.pass([])], 'reviewer').stderr, /Answer every item/)
})

test('ready refuses failing tests, missing contracts and conflict markers', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main')
  l.commit('a.js', 'a\n', 'no contract')
  assert.match(l.tool(['ready', l.file([])]).stderr, /Contract/)
  l.commit('b.js', 'b\n', 'x\n\nContract: call \\wrap()\\ first')
  assert.match(l.tool(['ready', l.file([])]).stderr, /backticks/)
  l.git('commit', '-q', '--amend', '-m', 'x\n\nContract: call `wrap()` first')
  l.commit('a.js', '<<<<<<< HEAD\n', 'x\n\nContract: none')
  assert.match(l.tool(['ready', l.file([])]).stderr, /markers/)
  l.commit('a.js', 'a\n', 'y')
  assert.match(l.tool(['ready', l.file([], ['node -e "process.exit(3)"'])]).stderr, /exit 3/)
})

test('decisions reach the next check and packing refs keeps the gate', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  l.ok(['decide', 'topic', 'Keep the new default']) 
  assert.equal(l.ok(['check']).decisions[0].decision, 'Keep the new default')
  l.git('gc', '-q'); l.git('pack-refs', '--all')
  assert.notEqual(l.tryGit('update-ref', 'refs/heads/main', 'topic').status, 0)
})

for (const hooks of ['.husky/_', '.git/hooks']) test('chain hooks in ' + hooks + ' and recover a reset', t => {
  const l = lab(t, hooks), own = hooks === '.git/hooks'
  const setting = () => l.tryGit('config', 'core.hooksPath').stdout.trim()
  const managed = setting()
  assert.equal(managed === '', own)
  const seen = () => readFileSync(join(l.dir, 'seen'), 'utf8')
  const head = l.commit('a', 'abc', 'change\n\nContract: none')
  assert.match(seen(), /pre-commit /)
  assert.match(seen(), new RegExp('reference-transaction prepared\\n.*' + head + ' refs/heads/idle'))
  assert.notEqual(l.tryGit('update-ref', 'refs/heads/main', head).status, 0)
  if (own) writeFileSync(join(l.dir, hooks, 'reference-transaction'), '#!/bin/sh\necho newer >> seen\n')
  else l.git('config', 'core.hooksPath', hooks)
  assert.equal(l.landNow('idle').main, head)
  assert.equal(setting(), managed)
  if (own) assert.match(seen(), /newer/)
})

test('moving the project keeps the gate and an absolute hooks folder', t => {
  for (const custom of [false, true]) {
    const l = lab(t, '.git/hooks')
    if (custom) {
      mkdirSync(join(l.dir, 'tools')); writeFileSync(join(l.dir, 'tools/pre-commit'), '#!/bin/sh\necho tools >> seen\n'); chmodSync(join(l.dir, 'tools/pre-commit'), 0o755)
      l.git('config', 'core.hooksPath', join(l.dir, 'tools')); l.ok(['install', 'main'])
    }
    const moved = l.dir + '-moved'
    t.after(() => rmSync(moved, { recursive: true, force: true }))
    renameSync(l.dir, moved)
    const git = (...args) => spawnSync('git', ['-C', moved, '-c', 'user.name=a', '-c', 'user.email=a@b', ...args], { encoding: 'utf8' })
    if (custom) spawnSync(process.execPath, [join(moved, '.git/pstack/landing.mjs'), 'check'], { cwd: moved })
    writeFileSync(join(moved, 'seen'), '')
    assert.equal(git('commit', '-q', '--allow-empty', '-m', 'x').status, 0)
    assert.match(readFileSync(join(moved, 'seen'), 'utf8'), custom ? /tools/ : /pre-commit[^]*reference-transaction/)
    assert.match(git('update-ref', 'refs/heads/main', 'idle').stderr, /gate refused/)
  }
})

test('landing stops when main moved while the gate was off', t => {
  const l = lab(t)
  l.git('checkout', '-q', 'main')
  l.git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', 'direct')
  l.git('checkout', '-qb', 'topic'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  assert.match(l.tool(['ready', l.file([])]).stderr, /moved from .* without a review/)
  override(open(l.dir), 'main', 'I made this commit')
  l.landNow('topic')
})

test('amending many times stays fast and landing clears old history', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'busy', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  for (let i = 0; i < 12; i++) l.git('commit', '-q', '--amend', '--allow-empty', '-m', i + '\n\nContract: none')
  const history = () => readFileSync(join(l.dir, '.git/pstack/history'), 'utf8').split('\n').filter(Boolean).length
  const runs = [1, 2, 3].map(() => new Promise(done => spawn(process.execPath, [cli, 'check'], { cwd: l.dir }).on('close', done)))
  return Promise.all(runs).then(codes => {
    assert.deepEqual(codes, [0, 0, 0]); assert.equal(history(), 12)
    const file = join(l.dir, '.git/pstack/history')
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(/"at":"\d{4}/g, '"at":"2020'))
    l.landNow('busy')
    assert.equal(history(), 0); assert.equal(l.git('for-each-ref', 'refs/pstack'), '')
  })
})

test('a new branch with an old name starts clean', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'fix', 'main')
  assert.match(l.tool(['decide', 'fix', 'Keep the old default']).stderr, /no work of its own/)
  l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.ok(['decide', 'fix', 'Keep the old default'])
  l.git('checkout', '-q', 'idle'); l.git('branch', '-D', 'fix'); l.git('checkout', '-qb', 'fix', 'main'); l.commit('b.js', 'b\n', 'b\n\nContract: none')
  assert.deepEqual(l.ok(['check']).decisions, [])
})

test('a replacement worker on a new branch inherits conflicts and decisions', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'first', 'main')
  l.commit('use.js', "import { wrap } from './lib.js'\nexport const shout = wrap('x')\n", 'use wrap\n\nContract: none')
  l.ok(['decide', 'first', 'Keep the box around text'])
  l.git('checkout', '-qb', 'other', 'main')
  l.commit('lib.js', 'export function boxWrap(text) {\n  return text\n}\n', 'rename\n\nContract: none')
  l.landNow('other')
  l.git('checkout', '-q', 'first'); l.git('rebase', '-q', 'main')
  l.git('checkout', '-qb', 'second')
  l.commit('more.js', 'x\n', 'continue')
  const found = l.ok(['check'])
  assert.deepEqual(ids(found), ['gone:wrap'])
  assert.equal(found.decisions[0].decision, 'Keep the box around text')
  l.git('checkout', '-qb', 'third', 'main'); l.git('reset', '-q', '--keep', 'second')
  assert.deepEqual(ids(l.ok(['check'])), ['gone:wrap'])
  l.git('checkout', '-qb', 'unrelated', 'main'); l.commit('z.js', 'z\n', 'z\n\nContract: none')
  assert.deepEqual(ids(l.ok(['check'])), [])
})

test('check prints commands that show both sides, and guides an open rebase', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'mine', 'main'); l.commit('lib.js', 'export const mine = 1\n', 'my side\n\nContract: none')
  l.git('checkout', '-qb', 'theirs', 'main'); l.commit('lib.js', 'export const theirs = 1\n', 'main side\n\nContract: none')
  l.landNow('theirs')
  l.git('checkout', '-q', 'mine')
  const shows = read => read.map(command => l.git(...command.slice(4).replaceAll("'", '').split(' ')))
  const [main, branch] = shows(l.ok(['check']).read)
  mkdirSync(join(l.dir, 'src'))
  for (const shell of process.platform === 'win32' ? ['pwsh', 'bash'] : ['bash'])
    assert.match(spawnSync(shell, ['-c', l.ok(['check']).read[0]], { cwd: join(l.dir, 'src'), encoding: 'utf8' }).stdout, /main side/, shell)
  assert.match(main, /main side/); assert.match(branch, /my side/)
  assert.notEqual(l.tryGit('rebase', 'main').status, 0)
  assert.match(l.tool(['check']).stderr, /rebase is still open/)
  l.put('lib.js', 'export const theirs = 1\nexport const mine = 1\n'); l.git('add', 'lib.js')
  l.git('-c', 'core.editor=true', 'rebase', '--continue')
  const [after, before] = shows(l.ok(['check']).read)
  assert.match(after, /main side/); assert.match(before, /my side/)
})

test('only the user can override, and landing works afterwards', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'quick', 'main'); const quick = l.commit('q.js', 'q\n', 'quick fix')
  assert.match(l.tool(['override', 'quick', 'urgent fix']).stderr, /Only the user/)
  l.git('checkout', '-q', 'main')
  assert.throws(() => override(open(l.dir), 'quick', ''), /reason/)
  assert.equal(override(open(l.dir), 'quick', 'urgent fix').main, quick)
  assert.equal(l.main(), quick)
  assert.equal(l.git('status', '--porcelain'), '')
  l.git('checkout', '-qb', 'next', 'main'); l.commit('n.js', 'n\n', 'n\n\nContract: none')
  assert.notEqual(l.tryGit('push', '-q', '.', 'next:main').status, 0)
  l.landNow('next')
})

test('a new worker continues a branch that main has left behind', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'first', 'main')
  l.commit('use.js', "import { wrap } from './lib.js'\nexport const shout = wrap('x')\n", 'use wrap\n\nContract: none')
  l.git('checkout', '-qb', 'other', 'main')
  l.commit('lib.js', 'export function boxWrap(text) {\n  return text\n}\n', 'rename\n\nContract: `wrap` is now `boxWrap`')
  l.landNow('other')
  l.git('checkout', '-qb', 'second', 'main'); l.git('reset', '-q', '--keep', 'first')
  const wanted = ids(l.ok(['check']))
  assert.equal(wanted.length, 2)
  l.git('rebase', '-q', 'main')
  assert.deepEqual(ids(l.ok(['check'])), wanted)
  l.commit('use.js', "import { boxWrap } from './lib.js'\nexport const shout = boxWrap('x')\n", 'move to boxWrap')
  l.landNow('second')
})

test('show keeps the findings for the next worker after main moves', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'bad', 'main'); l.commit('b.js', 'b\n', 'b\n\nContract: none')
  assert.match(l.tool(['show', 'bad']).stderr, /No ready record/)
  l.ok(['ready', l.file([])])
  assert.equal(l.ok(['show', 'bad']).stale, undefined)
  l.ok(['verdict', l.pass([], 'FAIL')], 'reviewer')
  l.git('checkout', '-qb', 'other', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none'); l.landNow('other')
  const shown = l.ok(['show', 'bad'])
  assert.match(shown.stale, /older record/)
  assert.equal(shown.verdicts[0].findings[0].problem, 'returns nothing')
})

test('renaming, deleting or respelling main is refused', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); const topic = l.commit('a.js', 'a\n', 'a')
  const start = l.main()
  const refused = (...args) => {
    assert.notEqual(l.tryGit(...args).status, 0, args.join(' '))
    assert.equal(l.main(), start, args.join(' ')); assert.equal(l.git('rev-parse', 'topic'), topic)
  }
  for (const packed of [false, true]) {
    if (packed) l.git('pack-refs', '--all')
    refused('branch', '-M', 'topic', 'main'); refused('branch', '-D', 'main'); refused('update-ref', '-d', 'refs/heads/main')
    if (process.platform === 'win32') refused('update-ref', 'refs/heads/Main', 'topic')
  }
  l.git('gc', '-q'); assert.equal(l.main(), start)
})

test('a worker cannot pass their own ready record, and long reviewer names stay apart', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  l.ok(['ready', l.file([])], 'a'); l.ok(['verdict', l.pass([])], 'b'); l.ok(['ready', l.file([])], 'b')
  assert.match(l.tool(['land', 'topic']).stderr, /no reviewer has passed/)
  assert.match(l.tool(['verdict', l.pass([])], 'a').stderr, /cannot review/)
  const end = 'x'.repeat(130)
  l.ok(['verdict', l.pass([], 'FAIL')], 'first' + end); l.ok(['verdict', l.pass([])], 'second' + end)
  assert.match(l.tool(['land', 'topic']).stderr, /filed FAIL/)
})

test('landing never overwrites an ignored file', t => {
  const l = lab(t)
  writeFileSync(join(l.dir, '.git/info/exclude'), '.env\n')
  l.git('checkout', '-qb', 'topic', 'main'); l.put('.env', 'theirs\n'); l.git('add', '-f', '.env'); l.git('commit', '-qm', 'env\n\nContract: none')
  l.ok(['ready', l.file([])]); l.ok(['verdict', l.pass([])], 'reviewer')
  l.git('checkout', '-q', 'main'); l.put('.env', 'secret\n')
  assert.notEqual(l.tool(['land', 'topic']).status, 0)
  assert.throws(() => override(open(l.dir), 'topic', 'urgent fix'), /\.env/)
  assert.equal(readFileSync(join(l.dir, '.env'), 'utf8'), 'secret\n')
  rmSync(join(l.dir, '.env')); l.ok(['land', 'topic'])
})

test('server hooks of the project keep running', t => {
  const l = lab(t, '.git/hooks')
  writeFileSync(join(l.dir, '.git/hooks/pre-receive'), '#!/bin/sh\nexit 1\n'); chmodSync(join(l.dir, '.git/hooks/pre-receive'), 0o755)
  assert.notEqual(l.tryGit('push', '-q', '.', 'idle:copy').status, 0)
  assert.equal(existsSync(join(l.dir, '.git/pstack/hooks/push-to-checkout')), false)
})

test('history survives renames and amended commits', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'first', 'main')
  l.commit('use.js', "import { wrap } from './lib.js'\nexport const shout = wrap('x')\n", 'use wrap\n\nContract: none')
  l.ok(['decide', 'first', 'Keep the box around text'])
  l.git('checkout', '-qb', 'other', 'main')
  l.commit('lib.js', 'export function boxWrap(text) {\n  return text\n}\n', 'rename\n\nContract: none')
  l.landNow('other')
  l.git('checkout', '-q', 'first'); l.git('rebase', '-q', 'main'); l.git('commit', '-q', '--amend', '-m', 'reworded\n\nContract: none')
  l.git('checkout', '-qb', 'replacement', 'main'); l.git('reset', '-q', '--keep', 'first'); l.git('branch', '-m', 'first', 'renamed')
  for (const branch of ['replacement', 'renamed']) {
    l.git('checkout', '-q', branch)
    const found = l.ok(['check'])
    assert.deepEqual(ids(found), ['gone:wrap'], branch)
    assert.equal(found.decisions.length, 1, branch)
  }
})

test('accented file names work in every check', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'mine', 'main'); l.commit('café file.js', '<<<<<<< HEAD\n', 'my side\n\nContract: none')
  assert.match(l.tool(['ready', l.file([])]).stderr, /markers remain in café file\.js/)
  l.commit('café file.js', 'mine\n', 'mine')
  l.git('checkout', '-qb', 'theirs', 'main'); l.commit('café file.js', 'theirs\n', 'main side\n\nContract: none'); l.landNow('theirs')
  l.git('checkout', '-q', 'mine')
  const { items, read } = l.ok(['check'])
  assert.equal(items[0].id, 'text:café file.js')
  assert.match(read[0], /-- ':\(top\)café file\.js'$/)
})

test('a refused merge prints a command that restores only its own changes', t => {
  const l = lab(t)
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('new.js', 'new\n', 'new')
  l.git('checkout', '-q', 'main'); l.put('lib.js', 'my unsaved edit\n')
  const refused = l.tryGit('merge', '--ff-only', 'topic')
  assert.notEqual(refused.status, 0)
  l.git(.../git (read-tree .+)/.exec(refused.stderr)[1].trim().split(' '))
  assert.equal(l.git('status', '--porcelain'), 'M lib.js')
  assert.equal(readFileSync(join(l.dir, 'lib.js'), 'utf8'), 'my unsaved edit\n')
})

test('a leftover lock from a stopped command is cleared', t => {
  const l = lab(t), lock = join(l.dir, '.git/pstack/lock')
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('a.js', 'a\n', 'a\n\nContract: none')
  for (const holder of ['', '999999999']) {
    writeFileSync(lock, holder); utimesSync(lock, new Date(0), new Date(0))
    l.ok(['check']); assert.equal(existsSync(lock), false)
  }
})

test('commands work from a subfolder', t => {
  const l = lab(t)
  mkdirSync(join(l.dir, 'packages/a'), { recursive: true })
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('packages/a/file.js', 'a\n', 'a\n\nContract: none'); l.commit('lib.js', '<<<<<<< HEAD\n', 'b')
  l.put('packages/a/ready', JSON.stringify({ answers: {}, tests: ['git --version'] }))
  const r = spawnSync(process.execPath, [cli, 'ready', 'ready'], { cwd: join(l.dir, 'packages/a'), encoding: 'utf8' })
  assert.match(r.stderr, /markers remain in lib\.js/)
})

test('workers can check and rewrite branches while others land', async t => {
  const l = lab(t)
  const go = (args, cwd) => new Promise(done => { let err = ''; const c = spawn(args[0], args.slice(1), { cwd, env: { ...process.env, T3CODE_THREAD_ID: 'w', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' } }); c.stderr.on('data', d => { err += d }); c.on('close', code => done({ code, err })) })
  l.git('checkout', '-qb', 'topic', 'main'); l.commit('use.js', "import { wrap } from './lib.js'\nexport const shout = wrap('x')\n", 'use wrap\n\nContract: none')
  l.ok(['decide', 'topic', 'Keep the box around text'])
  l.git('checkout', '-qb', 'rename', 'main'); l.commit('lib.js', 'export function boxWrap(text) {\n  return text\n}\n', 'rename\n\nContract: none'); l.landNow('rename')
  l.git('checkout', '-q', 'topic'); l.git('rebase', '-q', 'main')
  const old = join(l.dir, '.git/pstack/history')
  l.ok(['check']); writeFileSync(old, readFileSync(old, 'utf8').replaceAll(/"at":"\d{4}/g, '"at":"2020'))
  const wt = l.dir + '-topic'
  t.after(() => rmSync(wt, { recursive: true, force: true }))
  l.git('checkout', '-q', 'main'); l.git('worktree', 'add', '-q', wt, 'topic')
  let landing = true
  const failures = []
  const loop = async args => { while (landing) { const r = await go(args(), wt); if (r.code) failures.push(r.err) } }
  let n = 0
  const others = [loop(() => [process.execPath, cli, 'check']), loop(() => [process.execPath, cli, 'check']), loop(() => ['git', 'commit', '-q', '--amend', '-m', 'use wrap ' + n++ + '\n\nContract: none'])]
  for (const i of [1, 2, 3]) {
    l.git('checkout', '-qb', 'b' + i, 'main'); l.commit('b' + i + '.js', 'b\n', 'b\n\nContract: none')
    l.ok(['ready', l.file([])]); l.ok(['verdict', l.pass([])], 'reviewer')
    const r = await go([process.execPath, cli, 'land', 'b' + i], l.dir)
    if (r.code) failures.push(r.err)
  }
  landing = false
  await Promise.all(others)
  assert.deepEqual(failures, [])
  const found = JSON.parse(spawnSync(process.execPath, [cli, 'check'], { cwd: wt, encoding: 'utf8' }).stdout)
  assert.ok(ids(found).includes('gone:wrap')); assert.equal(found.decisions.length, 1)
})

test('clearing a custom hooks folder brings back the default hooks', t => {
  const l = lab(t, 'custom')
  l.git('config', '--unset', 'core.hooksPath')
  writeFileSync(join(l.dir, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n'); chmodSync(join(l.dir, '.git/hooks/pre-commit'), 0o755)
  l.ok(['check'])
  assert.equal(l.tryGit('config', 'core.hooksPath').stdout, '')
  assert.notEqual(l.tryGit('commit', '-q', '--allow-empty', '-m', 'x').status, 0)
  l.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'x')
  assert.match(l.tryGit('update-ref', 'refs/heads/main', 'idle').stderr, /gate refused/)
})

for (const [name, value, custom] of [['an empty', '', 'custom'], ['a first empty', ''], ['a /dev/null', '/dev/null']])
  test('the gate survives ' + name + ' hooks path, and project hooks stay off', t => {
    const l = lab(t, custom)
    for (const hook of ['custom/pre-commit', '.git/hooks/pre-commit']) {
      mkdirSync(dirname(join(l.dir, hook)), { recursive: true })
      writeFileSync(join(l.dir, hook), '#!/bin/sh\nexit 1\n'); chmodSync(join(l.dir, hook), 0o755)
    }
    l.git('config', '--local', 'core.hooksPath', value)
    l.ok(['check'])
    l.git('commit', '-q', '--allow-empty', '-m', 'x')
    assert.match(l.tryGit('update-ref', 'refs/heads/main', 'idle').stderr, /gate refused/)
  })

test('show and decide restore the gate too', t => {
  for (const args of [['show', 'idle'], ['decide', 'idle', 'Keep the default']]) {
    const l = lab(t, 'custom')
    l.git('config', '--unset', 'core.hooksPath')
    l.git('commit', '-q', '--allow-empty', '-m', 'x')
    l.tool(args)
    assert.match(l.tryGit('update-ref', 'refs/heads/main', 'idle').stderr, /gate refused/, args[0])
  }
})
