import { install } from './landing.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { devNull, homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCleanWorktree, assertLease, assertRemoteKept, assertVerified } from './git-checks.mjs'
import { gitFiles, prepareGit } from './git-overlay.mjs'

const cli = fileURLToPath(new URL('git-checks.mjs', import.meta.url))
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key]
Object.assign(env, {
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
})

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'git-checks-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(root, 'repo')
  const wt = join(root, 'other tree')
  mkdirSync(repo)
  const run = (file, ...args) =>
    execFileSync(file, args, {
      cwd: repo,
      env,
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

test('only clean, merged linked worktrees of the requested repo pass', (t) => {
  const { repo, wt, git, run, base } = fixture(t)
  const clean = () => assertCleanWorktree(repo, wt)
  assert.equal(run(process.execPath, cli, 'clean', repo, wt), 'ok')
  assert.throws(() => assertCleanWorktree(repo, repo))
  assert.throws(() => assertCleanWorktree(repo, '../other tree'))
  assert.throws(() => assertCleanWorktree(repo, wt, '--force'))
  assert.throws(() => assertCleanWorktree(fixture(t).repo, wt))
  git('worktree', 'lock', wt)
  assert.throws(clean)
  git('worktree', 'unlock', wt)
  git('config', 'status.showUntrackedFiles', 'no')
  mkdirSync(join(wt, 'dist'))
  writeFileSync(join(wt, 'dist/only-copy'), 'ignored')
  writeFileSync(join(wt, '.env'), 'ignored')
  clean()
  writeFileSync(join(wt, 'notes'), 'untracked')
  assert.throws(clean, /changes/)
  for (const file of ['notes', 'dist/only-copy', '.env']) rmSync(join(wt, file))
  writeFileSync(join(wt, '.gitignore'), 'edited')
  assert.throws(clean, /changes/)
  git('-C', wt, 'add', '.gitignore')
  assert.throws(clean, /changes/)
  git('-C', wt, 'commit', '-qm', 'unmerged')
  assert.throws(clean)
  git('update-ref', 'refs/remotes/origin/main', base)
  git('merge', '--ff-only', 'topic')
  assert.throws(clean)
  install(repo, 'main')
  clean()
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  clean()
})

test('a detached commit left in the worktree HEAD reflog blocks cleanup', (t) => {
  const { repo, wt, git } = fixture(t)
  git('-C', wt, 'switch', '--detach')
  git('-C', wt, 'commit', '--allow-empty', '-qm', 'only in HEAD log')
  git('-C', wt, 'switch', 'topic')
  assert.throws(() => assertCleanWorktree(repo, wt), /reflog/)
})

test('only explicit branch leases with full object IDs may force', () => {
  const id = 'a'.repeat(40)
  const pin = '--force-with-lease=refs/heads/team/demo:' + id
  assertLease('git push origin HEAD')
  assertLease('git push ' + pin + ' origin HEAD:team/demo')
  assertLease('git push ' + pin + 'b'.repeat(24))
  for (const flag of [
    '-f',
    '-uf',
    '--force',
    '--for',
    '--mirror',
    '+HEAD:demo',
    '--force-if-includes',
    '--force-with-lease',
    '--force-with-lease=demo:' + id,
    pin.slice(0, -1),
    pin.replace('team/', '../'),
    pin.replace(id, '0'.repeat(40)),
    pin + ' -f',
    pin + ' +HEAD:demo',
    pin + ' --force-with-lease',
  ]) {
    assert.throws(() => assertLease('git -C "repo path" push origin ' + flag), flag)
  }
  assert.throws(() => assertLease('git push ' + pin + ' && git push --force'))
})

for (const command of [
  'bash -lc "gh repo delete team/demo --yes"',
  'bash -euo pipefail -c "gh repo delete team/demo"',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command "gh repo delete team/demo"',
  "sh -c 'git push origin --delete demo'",
  'zsh -c "cd demo && gh repo archive"',
  'pwsh -Command "git push origin :demo"',
  'powershell.exe -NoProfile -Command "gh repo edit --enable-wiki"',
  'cmd /c "gh release delete v1"',
  'gh api -X DELETE https://api.github.com/repos/team/demo/git/refs/heads/demo',
  'gh api -X PATCH https://api.github.com/repos/team/demo',
  'GH_TOKEN=$(gh auth token) gh repo delete team/demo',
  'if ($x) {gh repo delete team/demo}',
])
  test(`refuses ${command}`, () => assert.throws(() => assertRemoteKept(command), /Ask the user/))

test('remote repositories, releases, branches and settings cannot be deleted or changed', () => {
  for (const command of [
    'gh repo delete team/demo --yes',
    '"C:\\Program Files\\GitHub CLI\\gh.exe" repo delete team/demo',
    'cd demo && gh repo archive team/demo',
    'gh repo edit --visibility public',
    'gh release delete v1',
    'gh release -R team/demo delete v1',
    'gh -Rteam/demo release delete v1',
    'gh --repo=team/demo pr merge 7 -d',
    'gh repo --yes delete team/demo',
    '& "C:\\Program Files (x86)\\GitHub CLI\\gh.exe" repo edit --enable-wiki',
    '/usr/local/bin/gh release delete v2',
    'git push --de origin demo',
    'git push --pru origin',
    'git push -vd origin demo',
    'gh api --hostname github.com --method=patch /repos/team/demo/',
    'gh api repos/team/demo -X=PATCH',
    'gh api -Farchived=true repos/team/demo',
    'gh api --field archived=true repos/team/demo',
    'gh api --raw-field=description=test repos/team/demo',
    'gh api --input=config.json repos/team/demo/rulesets',
    'gh api -H "Accept: application/json" -XDELETE "repos/team/demo/releases/3?x=1&y=2"',
    'gh pr merge 7 --squash --delete-branch',
    'gh pr merge 7 -sd',
    'gh pr merge --delete-branch',
    'gh pr close 7 -d',
    'git push origin --delete demo',
    'git push -d origin demo',
    'git -C repo push origin :demo',
    'git push origin ":refs/heads/demo"',
    'git push --prune origin',
    'gh api -X DELETE repos/team/demo',
    'gh api repos/team/demo -XPATCH -f visibility=public',
    'gh api /repos/{owner}/{repo} -f archived=true',
    'gh api --method=PUT repos/team/demo/rulesets/1 --input rule.json',
    'gh api --method DELETE repos/team/demo/branches/main/protection',
    'gh api -X DELETE repos/team/demo/git/refs/heads/demo',
    'gh api -X DELETE repos/team/demo/releases/1',
    "gh api graphql -f query='mutation { deleteRef(input: {refId: 1}) { clientMutationId } }'",
  ])
    assert.throws(() => assertRemoteKept(command), /Ask the user/, command)
  for (const command of [
    'rm -rf dist',
    'git commit -m "refuse gh repo delete"',
    'rg "gh repo delete" src',
    `bash -lc "git commit -m 'refuse gh repo delete'"`,
    'pwsh -Command "git push --dry-run origin --delete demo"',
    'GH_TOKEN=$(gh auth token) gh pr merge 7 --squash',
    'gh api https://api.github.com/repos/team/demo/issues/1/comments -f body=x',
    'git branch -D demo',
    "git stash push -- ':!package-lock.json'",
    'git -C repo stash push -- ":!dist"',
    'git push -u origin HEAD:demo',
    'git push --dry-run origin demo',
    'git push --dry-run origin --delete demo',
    'git push -nd origin demo',
    'git push --dr origin :demo',
    'gh pr comment 7 --body "gh repo delete team/demo"',
    'gh pr merge 7 --squash --body "no -d please"',
    'gh api repos/team/demo/issues/7/comments -f body="see repos/team/demo"',
    'gh api --method GET repos/team/demo --field page=2',
    'gh api repos/team/demo/actions/secrets/token -X DELETE',
    'gh api repos/team/demo/actions/variables/name -X PATCH',
    'gh api repos/team/demo/releases -f tag_name=v1',
    'git push origin refs/heads/demo:refs/heads/demo',
    'gh repo view team/demo',
    'gh release create v1',
    'gh pr merge 7 --squash --match-head-commit ' + 'a'.repeat(40),
    'gh pr merge 7 --delete-branch=false',
    'gh pr create --title "delete the release"',
    'gh api repos/team/demo',
    'gh api repos/team/demo/rulesets',
    'gh api -X GET repos/team/demo -f page=2',
    'gh api repos/team/demo/pulls/7/comments -f body=done',
    'gh api -X DELETE repos/team/demo/issues/comments/1',
    'gh api -X PATCH repos/team/demo/pulls/7 -f title=new',
    "gh api graphql -f query='query { viewer { login } }'",
  ])
    assertRemoteKept(command)
})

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

test('verification binds both full commit IDs even when the trees match', (t) => {
  const { repo, git, base, run } = fixture(t)
  git('commit', '--allow-empty', '-qm', 'same content')
  const head = git('rev-parse', 'HEAD')
  assert.equal(run(process.execPath, cli, 'verified', repo, head, base, head, base), 'ok')
  assert.throws(() => assertVerified(repo, head, base, base, base))
  assert.throws(() => assertVerified(repo, head, base, head, head))
  for (const bad of [head.slice(0, 8), 'a'.repeat(40), git('rev-parse', 'HEAD^{tree}')]) {
    assert.throws(() => assertVerified(repo, bad, base, bad, base))
  }
})

test('the pinned audit excludes build output and holds closed unmerged PRs', (t) => {
  const { root, repo, wt, run, git } = fixture(t)
  const plugin =
    process.env.PSTACK_FIXTURE_PLUGIN ??
    join(
      JSON.parse(readFileSync(join(homedir(), '.config/t3-pstack/continuity-install.json'), 'utf8'))
        .backup,
      'codex',
    )
  const script = join(root, gitFiles[0])
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(join(plugin, gitFiles[0]), script)
  prepareGit(root)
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
  git('branch', 'trunk', 'topic')
  install(repo, 'main')
  assert.throws(() => assertCleanWorktree(repo, wt), /no source branch/)
  install(repo, 'trunk')
  assertCleanWorktree(repo, wt)
  assert.equal(audit()[7], 'safe')
  mkdirSync(join(wt, 'dist'))
  for (const file of ['dist/a', 'dist/b', '.env']) writeFileSync(join(wt, file), 'unique')
  const dirty = audit()
  assert.equal(dirty[3], 'ignored:1')
  assert.equal(dirty[7], 'hold-ignored')
})
