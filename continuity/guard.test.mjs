import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync, mkdtempSync, rmSync, realpathSync, mkdirSync } from 'node:fs'
import { pickSource } from './homes.mjs'
import { store } from './store.mjs'
import { guard } from './guard.mjs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const shell = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd })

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

test('main chats enforce delegation and deletion rules across eager and proxied T3 names', (t) => {
  const { s, cwd } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base')
  const call = (name, args = {}) => guard(s, { toolCall: { name, args }, cwd })
  const valid = { role: 'implementation', clientRequestId: 'req-1' }
  const eagerNames = [
    'mcp_t3-code_delegate_task',
    'mcp_t3_code_delegate_task',
    'mcp_t3-code_direct_delegate_task',
    'mcp_t3_code-direct_delegate_task',
  ]
  const legacyNames = ['mcp__t3-code__delegate_task', 't3-code.delegate_task', 'delegate_task']
  for (const name of [...eagerNames, ...legacyNames])
    assert.throws(() => call(name, valid), /source BRANCH/, name)
  assert.throws(() => call('mcp_t3-code_tool_call', { name: 'delegate_task', arguments: valid }), /source BRANCH/)
  assert.throws(
    () => call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 'delegate_task', arguments: valid } }),
    /source BRANCH/,
  )
  assert.throws(
    () => call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: valid }),
    /source BRANCH/,
  )
  call('mcp_other_delegate_task', { role: 'general' })
  call('call_mcp_tool', { ServerName: 'other', ToolName: 'delegate_task', Arguments: { role: 'general' } })

  pickSource(cwd, { thread: 'parent', branch: 'main' })
  for (const name of [...eagerNames, ...legacyNames]) {
    assert.throws(() => call(name, { role: 'general', clientRequestId: 'req-1' }), /role/, name)
    assert.throws(() => call(name, { role: 'implementation' }), /clientRequestId/, name)
    call(name, valid)
  }
  assert.throws(
    () => call('mcp_t3-code_tool_call', { name: 'delegate_task', arguments: { role: 'general', clientRequestId: 'req-1' } }),
    /role/,
  )
  call('mcp_t3-code_tool_call', { name: 'delegate_task', arguments: valid })
  assert.throws(
    () => call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 'delegate_task', arguments: { role: 'general', clientRequestId: 'req-1' } } }),
    /role/,
  )
  call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 'delegate_task', arguments: valid } })
  call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: valid })

  for (const [name, args] of [
    ['mcp_t3-code_tool_call', {}],
    ['mcp_t3-code_tool_call', { name: 'delegate_task', arguments: '{bad' }],
    ['mcp_t3-code_tool_call', { name: 'delegate_task', arguments: 42 }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: '{bad' }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: '123' }],
  ]) assert.throws(() => call(name, args), name)

  assert.throws(() => call('mcp_t3-code_tool_call', { name: 'delete_branch', arguments: {} }), /Ask the user/)
  assert.throws(
    () => call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 'delete_branch', arguments: {} } }),
    /Ask the user/,
  )
  assert.throws(() => call('call_mcp_tool', { ServerName: 'other', ToolName: 'delete_branch' }), /Ask the user/)
})

test('workers refuse eager and proxied delegation while allowing eager replies and send_to_user', (t) => {
  const { s, cwd, dir, main } = fixture(t)
  const child = store(dir, 'child')
  const assigned = { parent: 'parent', task: main, brief: { id: main.id, role: 'feature' }, worktreePath: null }
  const call = (name, args = {}) => guard(child, { toolCall: { name, args }, cwd }, { assigned })

  call('mcp_t3-code_t3_submit_output', {})
  call('mcp_t3_code_direct_t3_submit_output', {})
  call('mcp__t3-code__t3_submit_output', {})
  assert.throws(() => call('mcp_other_t3_submit_output', {}), /Register/)

  child.begin({
    kind: 'worker',
    role: 'feature',
    parentThread: 'parent',
    parentId: main.id,
    goal: 'g',
    cwd,
  })
  const valid = { role: 'review', clientRequestId: 'r1' }
  for (const [name, args] of [
    ['mcp_t3-code_delegate_task', valid],
    ['mcp_t3_code_delegate_task', valid],
    ['mcp__t3-code__delegate_task', valid],
    ['t3-code.delegate_task', valid],
    ['mcp_t3-code_t3_thread_launch', {}],
    ['t3_thread_launch', {}],
    ['mcp_t3-code_tool_call', { name: 'delegate_task', arguments: valid }],
    ['mcp_t3-code_tool_call', { name: 't3_thread_launch', arguments: {} }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 'delegate_task', arguments: valid } }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 't3_thread_launch', arguments: {} } }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'send_to_user', Arguments: {} }],
  ]) assert.throws(() => call(name, args), /delegation/, name)

  call('mcp_t3-code_send_to_user', { message: 'hello' })
  call('mcp_other_delegate_task', { role: 'general' })
  assert.throws(() => call('mcp_t3-code_tool_call', { name: 'delete_branch', arguments: {} }), /Ask the user/)

  s.interrupt(main.id)
  call('mcp_t3-code_t3_submit_output', {})
  assert.throws(() => call('mcp_other_t3_submit_output', {}), /revoked/)
})

test('raw call_mcp_tool replies stay refused for unregistered, read-only and revoked workers', (t) => {
  const { s, cwd, dir, main } = fixture(t)
  const child = store(dir, 'child')
  const assigned = { parent: 'parent', task: main, brief: { id: main.id, role: 'review' }, worktreePath: null }
  const call = (name, args = {}) => guard(child, { toolCall: { name, args }, cwd }, { assigned })
  const rawReplies = [
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 't3_submit_output', Arguments: {} }],
    ['call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: { name: 't3_submit_output', arguments: {} } }],
  ]

  for (const [name, args] of rawReplies) assert.throws(() => call(name, args), /Register/, JSON.stringify(args))
  call('mcp_t3-code_t3_submit_output', {})

  child.begin({
    kind: 'worker',
    role: 'review',
    readOnly: true,
    parentThread: 'parent',
    parentId: main.id,
    goal: 'g',
    cwd,
  })
  for (const [name, args] of rawReplies) assert.throws(() => call(name, args), /read-only/, JSON.stringify(args))
  call('mcp_t3-code_t3_submit_output', {})

  s.interrupt(main.id)
  for (const [name, args] of rawReplies) assert.throws(() => call(name, args), /revoked/, JSON.stringify(args))
  call('mcp_t3-code_t3_submit_output', {})
})

test('tool_call validates proxy shape strictly while call_mcp_tool keeps legacy decoding', (t) => {
  const { s, cwd } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base')
  pickSource(cwd, { thread: 'parent', branch: 'main' })
  const call = (name, args = {}) => guard(s, { toolCall: { name, args }, cwd })
  const valid = { role: 'implementation', clientRequestId: 'req-1' }

  const badProxyInputs = [
    { name: 'delegate_task', arguments: null, args: valid },
    { name: 'delegate_task', args: valid },
    { name: 'delegate_task', arguments: JSON.stringify(valid) },
    { name: 'delegate_task', arguments: null },
    { name: 'delegate_task', arguments: [valid] },
    { name: 'delegate_task', arguments: valid, extra: true },
    { name: 'tool_call', arguments: { name: 'delegate_task', arguments: valid } },
    { name: 'mcp_t3-code_tool_call', arguments: { name: 'delegate_task', arguments: valid } },
    { name: 'tool_search', arguments: { query: 'delegate' } },
  ]
  for (const bad of badProxyInputs) {
    assert.throws(() => call('mcp_t3-code_tool_call', bad), /Malformed/, JSON.stringify(bad))
    assert.throws(
      () => call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'tool_call', Arguments: bad }),
      /Malformed/,
      'wrapped ' + JSON.stringify(bad),
    )
  }

  call('mcp_t3-code_tool_call', { name: '  delegate_task  ', arguments: valid, toolSummary: 'Delegate work' })
  call('mcp_t3-code_tool_call', { name: 'preview_status' })
  assert.throws(() => call('mcp_t3-code_tool_call', { name: 'delegate_task' }), /role/)
  call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: JSON.stringify(valid) })
  call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', args: valid })
  call('call_mcp_tool', {
    ServerName: 't3-code',
    ToolName: 'tool_call',
    Arguments: JSON.stringify({ name: 'delegate_task', arguments: valid }),
  })
})

test('force_push and worktree_remove rules inspect only the outer tool name', (t) => {
  const { s, cwd } = fixture(t)
  const call = (name, args = {}) => guard(s, { toolCall: { name, args }, cwd })
  for (const inner of ['can_force_push_now', 'force_push', 'worktree_remove'])
    call('call_mcp_tool', { ServerName: 'other', ToolName: inner, Arguments: {} })
  for (const outer of ['force_push', 'mcp_other_force_push', 'worktree_remove'])
    assert.throws(() => call(outer, {}), /guarded Git command/, outer)
  assert.throws(
    () => call('call_mcp_tool', { ServerName: 'other', ToolName: 'delete_branch', Arguments: {} }),
    /Ask the user/,
  )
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

test('main checks script files in their own checkout across shell forms and directory changes', t => {
  const { s, cwd, home } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'main')
  const dir = join(cwd, 'scratch space')
  mkdirSync(dir)
  for (const file of ['x.mjs', 'x.py', 'x.sh', 'x.ps1', 'x.cmd', 'probe']) writeFileSync(join(dir, file), '')
  writeFileSync(join(home, 'outside.mjs'), '')
  writeFileSync(join(cwd, 'tracked.mjs'), '')
  git('add', 'tracked.mjs')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'base')
  const tree = join(home, 'tree')
  git('worktree', 'add', '--detach', tree)
  writeFileSync(join(tree, 'new.mjs'), '')
  for (const thread of ['parent', 'linked']) pickSource(cwd, { thread, branch: 'main' })
  const run = (command, tool = 'Bash') => guard(s, { ...shell(command, dir), tool_name: tool })
  const refusal = /untracked script.*probe or edit to a worker/
  for (const cmd of [
    'node x.mjs', 'python x.py', 'python3 -m x', 'bash x.sh', 'bash -e x.sh', 'bash -x x.sh', './x.sh', './probe', '. x.sh', 'source x.sh',
    'env A=1 node --import x.mjs', 'A=1 node --import=./x.mjs -e "1"', 'node --require x.mjs',
    'node --import ' + pathToFileURL(join(dir, 'x.mjs')).href,
    'bash -lc "node x.mjs"', 'node ../../outside.mjs', 'node ../../tree/new.mjs',
    'cd .. && cd "scratch space" && node x.mjs', 'cd ..; node "scratch space/x.mjs"',
    'node "' + join(dir, 'x.mjs').replaceAll('\\', '/').replace(/^([a-z]):/i, '/$1') + '"',
  ]) assert.throws(() => run(cmd), refusal, cmd)
  for (const cmd of [
    'pwsh -File x.ps1', 'powershell.exe -ExecutionPolicy Bypass -File x.ps1', '& x.ps1', '.\\x.ps1',
    '$p = ".\\x.ps1"; & $p', 'cmd /c x.cmd', 'Set-Location ..; & ".\\scratch space\\x.ps1"', '$a = "x.mjs"; node $a',
    '& "' + process.execPath + '" "' + join(dir, 'x.mjs') + '"',
  ]) assert.throws(() => run(cmd, 'PowerShell'), refusal, cmd)
  for (const cmd of ['node absent.mjs', 'node -e "console.log(1)"', 'node ../tracked.mjs',
    'node ../../tree/tracked.mjs', 'cat x.py', 'python -c "print(1)"', 'echo node x.mjs']) run(cmd)
  assert.throws(() => run(`node -e "require('fs').writeFileSync('file', 'x')"`), /production code/)
  const landing = join(cwd, '.git/pstack/landing.mjs')
  const linked = store(home, 'linked')
  linked.begin({ cwd: tree, goal: 'test' })
  guard(linked, shell('node "' + landing + '" check', tree))
  assert.throws(() => run('node x.mjs; node ../tracked.mjs'), refusal)
})

test('main refuses scripts created earlier in the same Bash or PowerShell command', t => {
  const { s, cwd, main } = fixture(t)
  execFileSync('git', ['init', '-q', cwd])
  const audit = '.audit/poteto/' + main.id + '/scratch'
  const run = (command, tool = 'Bash') => guard(s, { ...shell(command, cwd), tool_name: tool })
  for (const cmd of [
    "mkdir -p " + audit + " && cat > " + audit + "/p.mjs <<'EOF'\nconsole.log(1)\nEOF\nnode " + audit + "/p.mjs",
    "cd .. && cat > q.mjs <<'EOF'\nx\nEOF\nnode q.mjs",
    'echo x > ../p.py && python ../p.py', 'cp tracked.mjs ../c.mjs && node ../c.mjs',
    'cd ..; mv x.sh z.sh; bash z.sh', 'tee ../t.sh <<< x; . ../t.sh',
    'printf x > ../a.sh; bash -c "bash ../a.sh"',
  ]) assert.throws(() => run(cmd), /untracked script/, cmd)
  for (const cmd of [
    "Set-Content ../n.ps1 'x'; & ../n.ps1", "'x' | Out-File ../n.mjs; node ../n.mjs",
    'Copy-Item tracked.mjs ../c.mjs; node ../c.mjs', 'cd ..; Move-Item x.mjs m.mjs; node m.mjs',
    "@'\nx\n'@ | Set-Content " + audit + '/h.py; python ' + audit + '/h.py',
    "'x' > ../r.mjs; node ../r.mjs",
  ]) assert.throws(() => run(cmd, 'PowerShell'), /untracked script/, cmd)
  run('node ../absent.mjs; echo x > ../absent.mjs')
  run('echo x > ../other.mjs; node ../absent.mjs')
})

test('interpreters check the first file and every script even after a tracked option value', t => {
  const { s, cwd } = fixture(t)
  execFileSync('git', ['init', '-q', cwd])
  const tracked = ['tracked.mjs', 'package.json', 'tool.py']
  for (const file of [...tracked, 'notes.md', 'x.mjs', 'x.sh', 'x.ps1']) writeFileSync(join(cwd, file), '')
  execFileSync('git', ['add', ...tracked], { cwd })
  const run = (command, tool = 'Bash') => guard(s, { ...shell(command, cwd), tool_name: tool })
  run('node --no-warnings tracked.mjs notes.md')
  for (const cmd of [
    'node --foo bar baz x.mjs', 'node --test tracked.mjs x.mjs', 'node -- tracked.mjs x.mjs',
    'node --env-file package.json x.mjs', 'bash --rcfile tool.py x.sh', 'node missing.mjs notes.md',
    'timeout 10 node --env-file package.json x.mjs', 'node tracked.mjs x.sh',
    "cat > ../p.mjs <<'EOF'\nx\nEOF\nnode --env-file package.json ../p.mjs",
  ]) assert.throws(() => run(cmd), /untracked script/, cmd)
  for (const cmd of ['pwsh -NoProfile -SettingsFile package.json x.ps1',
    "Set-Content ../s.mjs 'x'; node --env-file package.json ../s.mjs"])
    assert.throws(() => run(cmd, 'PowerShell'), /untracked script/, cmd)
})

test('combined inline flags allow input data and still check writes', t => {
  const { s, cwd } = fixture(t)
  execFileSync('git', ['init', '-q', cwd])
  writeFileSync(join(cwd, 'notes.md'), '')
  const run = cmd => guard(s, shell(cmd, cwd))
  for (const cmd of ['node -pe "1" < notes.md', "perl -ne 'print' notes.md", "perl -lne 'print' notes.md"]) run(cmd)
  assert.throws(() => run(`node -pe "require('fs').writeFileSync('file', 'x')"`), /production code/)
})

test('interpreter option values cannot hide untracked scripts', t => {
  const { s, cwd } = fixture(t)
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true })
  for (const file of ['x.sh', 'x.mjs', 'node_modules/.bin/tsc']) writeFileSync(join(cwd, file), '')
  const run = cmd => guard(s, shell(cmd, cwd))
  for (const cmd of [
    'bash -o pipefail x.sh', 'bash -euo pipefail x.sh', 'node --stack-size 100 x.mjs',
    'node --test-reporter spec x.mjs', 'node --test-name-pattern foo x.mjs',
    'node --test --test-reporter spec x.mjs', 'node --test --test-reporter spec one.mjs x.mjs',
    './node_modules/.bin/tsc --noEmit',
  ]) assert.throws(() => run(cmd), /untracked script/, cmd)
  execFileSync('git', ['init', '-q', cwd])
  execFileSync('git', ['add', 'x.mjs'], { cwd })
  for (const cmd of ['node --test --test-reporter spec x.mjs', 'npm test', 'npm run build',
    'git log --oneline', 'rg x.sh', 'node -e "console.log(1)" x.sh']) run(cmd)
})

test('main checks scripts and writes through wrappers and script input redirects', t => {
  const { s, cwd } = fixture(t)
  execFileSync('git', ['init', '-q', cwd])
  for (const file of ['x.sh', 'x.cmd', 'x.mjs']) writeFileSync(join(cwd, file), '')
  const run = cmd => guard(s, shell(cmd, cwd))
  for (const prefix of ['timeout 10', 'nohup', 'time', 'nice', 'command', 'exec', 'sudo', 'xargs', 'time nice -n 5', 'sudo -n']) {
    assert.throws(() => run(prefix + ' node x.mjs'), /untracked script/, prefix)
    assert.throws(() => run(prefix + ' rm tracked.mjs'), /production code/, prefix)
  }
  for (const cmd of ['cmd /c call x.cmd', 'bash < x.sh', 'cat x.sh | bash', 'node < x.mjs', 'cat x.mjs | node'])
    assert.throws(() => run(cmd), /untracked script/, cmd)
  for (const command of ['Start-Process -Wait node x.mjs', 'Start-Process node -ArgumentList x.mjs',
    "Invoke-Expression 'node x.mjs'", 'Get-Content x.mjs | node', 'Get-Content x.sh | iex'])
    assert.throws(() => guard(s, { tool_name: 'PowerShell', tool_input: { command }, cwd }), /untracked script/, command)
  for (const cmd of ['cat x.sh | rg foo', 'cat x.sh | node -e "console.log(1)"', 'time git status']) run(cmd)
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
  writeFileSync(join(cwd, 'probe.mjs'), '')
  check(shell('node probe.mjs', cwd))
  check(shell('echo x > new.mjs && timeout 10 node new.mjs', cwd))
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
  s.interrupt(main.id)
  assert.equal(s.read().id, main.id)
  assert.throws(() => check(edit), /revoked/)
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
  execFileSync('git', ['init', '-q'], { cwd })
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
    assert.throws(() => run(written + 'override topic "not mine to do"'), /Only the user.*own terminal/)
    for (const cmd of ['git config --local core.hooksPath other', 'git -c core.hooksPath=off commit',
      'GIT_CONFIG_COUNT=1 git commit', '$env:GIT_CONFIG_KEY_0="core.hooksPath"',
      'echo bad > .git/hooks/reference-transaction', 'echo bad > .husky/_/pre-commit',
      'echo bad > .git/pstack/config.json'])
      assert.throws(() => run(cmd), /landing commands/, cmd)
  }
})
