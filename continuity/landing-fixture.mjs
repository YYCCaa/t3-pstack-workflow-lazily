import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { choose, open } from './landing.mjs'

// A throwaway repository with the gate installed, for the landing tests.
export const cli = fileURLToPath(new URL('./landing.mjs', import.meta.url))
export function lab(t, hooks) {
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
  choose(open(dir), 'worker', 'main', 'work on main')
  const answers = items => Object.fromEntries(items.map(i => [i.id, 'handled this one']))
  const file = (items, tests = ['git --version']) => { put('../' + dir.split(/[\\/]/).pop() + '.json', JSON.stringify({ answers: answers(items), tests })); return join(dir, '../' + dir.split(/[\\/]/).pop() + '.json') }
  t.after(() => rmSync(dir + '.json', { force: true }))
  const pass = (items, verdict = 'PASS') => { writeFileSync(dir + '.json', JSON.stringify({ verdict, checks: [{ did: 'ran the change', saw: 'it works' }],
    findings: verdict === 'FAIL' ? [{ where: 'lib.js', problem: 'returns nothing' }] : [], answers: answers(items) })); return dir + '.json' }
  const landNow = branch => { git('checkout', '-q', branch); const { items } = ok(['check']); ok(['ready', file(items)]); ok(['verdict', pass(items)], 'reviewer'); return ok(['land', branch]) }
  return { dir, git, tryGit, tool, ok, put, commit, file, pass, landNow, main: () => git('rev-parse', 'main') }
}
