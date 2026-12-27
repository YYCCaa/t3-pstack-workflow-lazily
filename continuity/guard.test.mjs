import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync, mkdtempSync, rmSync, realpathSync, mkdirSync } from 'node:fs'
import { store } from './store.mjs'
import { guard, protectSandboxCommand } from './guard.mjs'
import { fileURLToPath } from 'node:url'

const shell = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd })

test('sandbox commands allow local cleanup and worktree listing but refuse PR merges', () => {
  for (const cmd of ['del file', 'erase file', 'rm -rf build', 'rmdir build', 'rd build', 'Remove-Item file',
    'unlink file', 'Clear-Content file', 'truncate file', 'git worktree list --porcelain'])
    protectSandboxCommand(cmd)
  for (const cmd of ['git push', 'git.exe gc', 'git maintenance run', 'git pack-refs', 'git worktree prune',
    'git worktree add x', 'git worktree list && git worktree remove x', 'gh repo delete', 'gh release delete',
    'gh branch delete', 'gh pr merge 7', 'npm publish', 'vercel deploy'])
    assert.throws(() => protectSandboxCommand(cmd), /approval/)
})
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'pstack-guard-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const dir = join(home, '.local/state/t3-pstack/continuity')
  const s = store(dir, 'parent')
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const main = s.begin({ goal: 'test', cwd })
  return { s, cwd, dir, home, main }
}

test('main chats refuse remote deletions through Antigravity MCP calls', (t) => {
  const { s, cwd } = fixture(t)
  const run = args => guard(s, { toolCall: { name: 'call_mcp_tool', args }, cwd })
  run({ ToolName: 'deploy' })
  for (const key of ['ToolName', 'toolName', 'tool_name'])
    assert.throws(() => run({ [key]: 'delete_branch' }), /Ask the user/)
})

test('force pushes require a pinned lease for the destination branch', (t) => {
  const { s, cwd } = fixture(t)
  const run = (cmd) => guard(s, shell(cmd, cwd))
  run('git push --force-with-lease=refs/heads/a:' + 'a'.repeat(40) + ' origin HEAD:refs/heads/a')
  assert.throws(() => run('git push --force-with-lease origin main'), /explicit branch/)
  assert.throws(
    () =>
      run('git push --force-with-lease=refs/heads/a:' + 'a'.repeat(40) + ' origin HEAD:refs/heads/b'),
    /matching branches/,
  )
  assert.throws(() => run('git worktree remove --force fake'), /absolute_path/i)
})

test('worker edits stay in the assigned checkout and stop on parent interruption', (t) => {
  const { s, cwd, dir, main } = fixture(t)
  const child = store(dir, 'child')
  child.begin({
    kind: 'worker',
    role: 'feature',
    parentThread: 'parent',
    parentId: main.id,
    goal: 'g',
    cwd,
  })
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'x' }, cwd }
  guard(s, edit)
  const assigned = { parent: 'parent', task: main, brief: { id: main.id, role: 'feature' }, worktreePath: null }
  const check = (input) => guard(child, input, { assigned })
  check(edit)
  check(shell('terraform destroy', cwd))
  check({ tool_name: 'apply_patch', tool_input: { patch: '*** Delete File: file' }, cwd })
  for (const tool_name of ['send_message', 'deploy']) check({ tool_name, cwd })
  assert.throws(() => check(shell('gh repo delete team/demo', cwd)), /Ask the user/)
  assert.throws(() => check({ tool_name: 'mcp__github__delete_branch', cwd }), /Ask the user/)
  for (const verb of ['land topic', 'layout', '"land" topic', "'layout'"])
    assert.throws(() => check(shell('node ".git/pstack/landing.mjs" ' + verb, cwd)), /Only the main chat/)
  check(shell('node ".git/pstack/landing.mjs" check', cwd))
  check(shell('git status', dir))
  check(shell('touch x', dir))
  assert.throws(() => check({ ...edit, tool_input: { file_path: join(dir, 'x') } }), /outside.*checkout/)
  execFileSync('git', ['init', '-q', '-b', 'base', dir])
  for (const command of ['touch x', 'git clean -fd'])
    assert.throws(() => check(shell(command, dir)), /outside.*checkout/)
  assert.throws(
    () =>
      check({
        tool_name: 'apply_patch',
        cwd,
        tool_input: { command: '*** Add File: ../outside' },
      }),
    /outside/,
  )
  s.finish(main.id)
  assert.throws(() => guard(child, edit), /revoked/)
})

test('ordinary operations pass through active main hooks on all providers', (t) => {
  const { home, cwd } = fixture(t)
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const ag = provider === 'antigravity'
    const invoke = (name, args, thread = 'parent') => {
      const input = ag
        ? { hookEventName: 'PreToolUse', toolCall: { name, args }, cwd }
        : { hook_event_name: 'PreToolUse', tool_name: name, tool_input: args, cwd }
      const env = { ...process.env, USERPROFILE: home, HOME: home, T3CODE_HOME: home, T3CODE_THREAD_ID: thread }
      const result = execFileSync(process.execPath, [fileURLToPath(new URL('pretool.mjs', import.meta.url)), provider], {
        env, cwd, input: JSON.stringify(input), windowsHide: true,
      })
      return JSON.parse(result)
    }
    const command = (cmd, thread) => ag
      ? invoke('run_command', { CommandLine: cmd }, thread)
      : provider === 'codex' ? invoke('exec_command', { cmd }, thread) : invoke('Bash', { command: cmd }, thread)
    const refusal = command('git push --force')
    assert.equal(ag ? refusal.decision : refusal.hookSpecificOutput.permissionDecision, 'deny')
    assert.deepEqual(command('git push --force', 'idle'), {})
    for (const cmd of ['gh repo delete team/demo --yes', 'git push origin --delete demo']) {
      const reply = command(cmd)
      assert.match(ag ? reply.reason : reply.hookSpecificOutput.permissionDecisionReason, /Ask the user/)
      assert.deepEqual(command(cmd, 'idle'), {})
    }
    assert.deepEqual(command('Remove-Item file'), {})
    assert.deepEqual(invoke('apply_patch', { patch: '*** Delete File: file' }), {})
    assert.deepEqual(command('gh pr merge 7'), {})
    assert.deepEqual(invoke('pull_request_merge', {}), {})
  }
})

test('landing commands remain available while the gate and forwarded hooks are protected', t => {
  const { s, cwd } = fixture(t)
  const dir = join(cwd, '.git/pstack')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ previousHooksPath: '.husky/_' }))
  for (const [tool_name, key] of [['exec_command', 'cmd'], ['Bash', 'command'], ['run_command', 'CommandLine']]) {
    const run = cmd => guard(s, { cwd, tool_name, tool_input: { [key]: cmd } })
    for (const verb of ['show topic', 'land topic', 'decide topic "Keep the original default"'])
      run('node "' + join(dir, 'landing.mjs') + '" ' + verb)
    const written = 'node "$(git rev-parse --path-format=absolute --git-common-dir)/pstack/landing.mjs" '
    for (const verb of ['check', 'ready .audit/ready', 'show topic', 'verdict .audit/verdict', 'land topic', 'decide topic "Keep the original default"'])
      run(written + verb)
    run(written + 'layout')
    assert.throws(() => run(written + 'override topic "not mine to do"'), /landing commands/)
    for (const cmd of ['git config --local core.hooksPath other', 'git -c core.hooksPath=off commit',
      'GIT_CONFIG_COUNT=1 git commit', '$env:GIT_CONFIG_KEY_0="core.hooksPath"',
      'echo bad > .git/hooks/reference-transaction', 'echo bad > .husky/_/pre-commit',
      'echo bad > .git/pstack/config.json'])
      assert.throws(() => run(cmd), /landing commands/, cmd)
  }
})
