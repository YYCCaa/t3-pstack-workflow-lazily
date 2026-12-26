import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { open, override } from './landing.mjs'

const cli = fileURLToPath(new URL('./landing.mjs', import.meta.url))
function lab(t, hooks) {
  const dir = mkdtempSync(join(tmpdir(), 'landing-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b', T3CODE_THREAD_ID: 'worker' }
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
  const l = lab(t, hooks)
  const managed = l.git('config', 'core.hooksPath')
  assert.equal(JSON.parse(readFileSync(join(l.dir, '.git/pstack/config.json'))).previousHooksPath,
    hooks === '.git/hooks' ? join(l.dir, hooks) : hooks)
  const head = l.commit('a', 'abc', 'change\n\nContract: none')
  const seen = readFileSync(join(l.dir, 'seen'), 'utf8')
  assert.match(seen, /pre-commit /)
  assert.match(seen, new RegExp('reference-transaction prepared\\n.*' + head + ' refs/heads/idle'))
  assert.notEqual(l.tryGit('update-ref', 'refs/heads/main', head).status, 0)
  l.git('config', 'core.hooksPath', hooks)
  assert.match(l.tool(['land', 'idle']).stderr, /inactive/)
  l.ok(['install', 'main'])
  assert.equal(l.git('config', 'core.hooksPath'), managed)
  assert.equal(l.landNow('idle').main, head)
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
  const shows = read => read.map(command => l.git(...command.slice(4).replaceAll('"', '').split(' ')))
  const [main, branch] = shows(l.ok(['check']).read)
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
