import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pretool } from './pretool.mjs'
import { store } from './store.mjs'

test('provider tools and shells respect the destination of each write', async t => {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'write paths-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  Object.assign(process.env, { USERPROFILE: home, HOME: home, T3CODE_HOME: home, T3CODE_THREAD_ID: 'parent' })
  const repo = join(home, 'repo')
  const bare = join(home, 'project')
  const git = (...args) => execFileSync('git', args, { windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'base', repo)
  git('-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base')
  git('clone', '--bare', repo, join(bare, '.git'))
  const tree = join(bare, 'worktrees', 'feature')
  git('-C', bare, 'worktree', 'add', '-b', 'feature', tree)
  const state = join(home, '.local/state/t3-pstack/continuity')
  const task = store(state, 'parent').begin({ goal: 'test', cwd: repo })
  const notes = join(repo, '.audit/poteto', task.id)
  mkdirSync(notes, { recursive: true })
  symlinkSync(tree, join(notes, 'link'), 'junction')
  const check = async (provider, name, args, cwd = repo, extra = {}) => {
    const payload = provider === 'antigravity' ? { toolCall: { name, args } } : { tool_name: name, tool_input: args }
    const r = await pretool(provider, JSON.stringify({ ...payload, cwd, ...extra }))
    return r.reason ?? r.hookSpecificOutput?.permissionDecisionReason
  }
  const refusal = /orchestrator.*production code.*context window.*delegate_task.*implementation.*\.audit/i
  const bash = (command, cwd) => check('claude', 'Bash', { command }, cwd)
  for (const command of [
    'cat x > src/y', 'cat <<EOF >>src/y\nhello\nEOF', 'echo hi | tee src/y',
    'sed -i s/a/b/ src/y', 'perl -pi -e "s/a/b/" src/y', 'cp x src/y', 'mv x src/y',
    'rm -f x', 'touch x', 'mkdir src', 'del file', 'cmd /c del file', 'bash -c "rm file"', 'echo a | Out-File src/y',
    'Set-Content -LiteralPath src/y -Value hello', 'scbOther | ac src/y',
    '[IO.File]::WriteAllText("x","hi")', 'node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"',
    'python -c "open(\'x\',\'w\').write(\'hi\')"', 'npx prettier --write .', 'eslint --fix file',
    'npm install', 'pnpm add dep', 'yarn install', 'git -c user.name=x commit -m hi',
    ...'add commit apply am checkout switch restore reset merge rebase cherry-pick revert stash pull rm mv clean'.split(' ').map(v => 'git ' + v),
  ]) assert.match(await bash(command), refusal, command)
  for (const command of [
    'git diff', 'git status', 'git fetch origin', 'git log', 'git push origin HEAD',
    'gh pr view 3', 'git worktree add ../tree origin/main', 'git worktree list', 'node --test',
    'npm test', 'sed -n 1p x', 'rg "git add" .', 'git diff > .audit/poteto/id/evidence/x',
    'cat x > ../scratch', 'cp x ../copy', 'echo hi | Out-File -FilePath ../copy',
    'git status 2>&1', 'cat x > /dev/null', 'prettier --check .', 'rg -w pattern',
  ]) assert.equal(await bash(command), undefined, command)
  assert.equal(await bash('mkdir scratch', bare), undefined)
  assert.match(await check('antigravity', 'run_command', { CommandLine: 'rm file' }, null), refusal)
  assert.match(await bash('echo text >> .git/config'), refusal)
  assert.match(await bash('cd worktrees/feature && touch x', bare), refusal)
  assert.match(await bash('git -C worktrees/feature add x', bare), refusal)
  assert.match(await bash('Set-Location "worktrees/feature"; ni x', bare), refusal)
  assert.match(await bash('echo x > link/file', notes), refusal)
  assert.match(await check('claude', 'Write', { file_path: 'file' }, repo, { agent_id: 'nested' }), refusal)
  assert.match(await check('claude', 'PowerShell', { command: 'ri src' }), refusal)
  assert.match(await check('codex', 'exec_command', { cmd: 'rm x', workdir: tree }, bare), refusal)
  assert.match(await check('codex', 'apply_patch', { input: '*** Update File: ../outside\n*** Move to: x' }), refusal)
  assert.match(await check('codex', 'exec', { code: 'await tools.exec_command({cmd:"ls"}); await tools.exec_command({cmd:"git add ."})' }), refusal)
  assert.match(await check('codex', 'exec', 'await tools.apply_patch("*** Add File: x\\n+hi")'), refusal)
  for (const name of ['edit_file', 'write_file', 'multi_replace_file_content', 'replace_file_content', 'write_to_file'])
    assert.match(await check('antigravity', name, { TargetFile: join(tree, 'file') }, bare), refusal)
  assert.match(await check('antigravity', 'run_command', { CommandLine: 'rm file', Cwd: tree }, bare,
    { rootConversationId: 'parent', conversationId: 'nested' }), refusal)
  assert.equal(await check('antigravity', 'read_file', { Path: join(tree, 'file') }), undefined)
  assert.equal(await check('claude', 'Write', { file_path: join(notes, 'plan.md') }), undefined)
  process.env.T3CODE_THREAD_ID = 'ordinary'
  assert.equal(await bash('git add .'), undefined)
})
