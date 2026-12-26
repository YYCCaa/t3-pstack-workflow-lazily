import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
