// test-environment: host
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { gitFiles, prepareGit } from './git-overlay.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './git-checks-fixture.mjs'

const cli = fileURLToPath(new URL('git-checks.mjs', import.meta.url))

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

test('the pinned audit counts ignored files inside dist and holds closed unmerged PRs', (t) => {
  const { root, wt, run, git } = fixture(t)
  const plugin = join(import.meta.dirname, '../plugin')
  const script = join(root, gitFiles[0])
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(join(plugin, gitFiles[0]), script)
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
  assert.equal(dirty[3], 'ignored:3')
  assert.equal(dirty[7], 'hold-ignored')
})
