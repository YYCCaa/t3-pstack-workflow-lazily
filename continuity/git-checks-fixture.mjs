import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitFixture, useGitConfig } from './git-fixture.mjs'

const env = { ...process.env }
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key]
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
})

export function fixture(t, current = true) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'git-checks-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(root, 'repo')
  const wt = join(root, 'other tree')
  const config = gitFixture(root, repo, wt, join(root, 'remote.git'))
  if (current) useGitConfig(t, config)
  mkdirSync(repo)
  const run = (file, ...args) =>
    execFileSync(file, args, {
      cwd: repo,
      env: { ...env, ...config },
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
