// test-environment: mxc
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { store } from './store.mjs'
import { approve, completeRun, guard } from './guard.mjs'
import { t3Fixture } from './t3-fixture.mjs'
import { gitFixture, useGitConfig } from './git-fixture.mjs'
import { fileURLToPath } from 'node:url'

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

test('desktop main accepts only standalone literal commands for this CLI, thread and checkout', t => {
  const { s, cwd, home, main } = fixture(t)
  const cli = fileURLToPath(new URL('continuity.mjs', import.meta.url)).replaceAll('\\', '/')
  const explicit = '"' + process.execPath.replaceAll('\\', '/') + '" "' + cli + '"'
  const prefix = 'node "' + cli + '" '
  const command = prefix + 'guide dispatch'
  const call = (cmd, extra = {}) => guard(s, { tool_name: 'exec_command', tool_input: { cmd, ...extra }, cwd })
  for (const text of [command, prefix + '--thread "parent" status', explicit + ' read file.txt',
    '& ' + explicit + ' guide skill', prefix + 'save ' + main.id + ' "progress" "next"',
    prefix + 'verify git diff origin/main HEAD', prefix + 'verify node --test test.mjs']) call(text)
  for (const text of [
    command.replace(cli, home + '/continuity.mjs'), command.replace('node', 'env node'),
    'cmd /c ' + command, 'powershell -Command ' + command, 'node -r ./file.js "' + cli + '" status',
    command + '; echo test', command + '\nwhoami', command + ' > file', command + ' &',
    prefix + '--thread other status', prefix + '--thread parent --thread other status',
    prefix + 'audit plan.md "$(whoami)"', prefix + 'audit plan.md "bad%PATH%"',
    prefix + 'audit plan.md "bad\`n"', prefix + 'audit plan.md "bad” & whoami & “text"',
    prefix + 'save ' + main.id + ' done next checks "node%3Atask"',
    prefix + 'park ' + main.id + ' done next checks "node%3Atask"',
    prefix + 'audit plan.md "ok" extra', prefix + 'audit decisions.tsv "a" > decisions.tsv',
    prefix + 'verify git diff --output=tracked', prefix + 'verify git log --ext-diff',
    prefix + 'artifact a.txt "bad"', prefix + 'begin task', prefix + 'handoff ' + main.id + ' a b',
  ]) assert.throws(() => call(text), /guide dispatch/, text)
  for (const extra of [{ env: { NODE_OPTIONS: '-r ./other' } }, { command: command }, { shell: 'bash' },
    { tty: true }, { run_in_background: true }, { sandbox_permissions: 'require_escalated' }])
    assert.throws(() => call(command, extra), /Poteto main/)
  assert.throws(() => call(command, { workdir: home }), /project root/)
  assert.throws(() => guard(s, { tool_name: 'exec_command', tool_input: { command } }), /Poteto main/)
  assert.throws(() => guard(s, { ...shell(command, cwd), toolCall: { name: 'edit_file' } }), /ambiguous/)
  for (const tool_name of ['functions.exec', 'write_stdin', 'node_repl', 'MultiEdit', 'Write', 'Task',
    'send_message', 'mcp__evil__task_status', 't3-code.apply_patch', 't3_thread_handoff', 'schedule_task'])
    assert.throws(() => guard(s, { tool_name }), /Poteto main/, tool_name)
})

const merge = { repository: 'fixture/repo', number: 7, method: 'squash', expectedHeadSha: 'a'.repeat(40) }

test('only T3 server aliases can enter the merge gate', t => {
  const { s, cwd } = fixture(t)
  const check = tool_name => guard(s, { tool_name, tool_input: merge, cwd })
  for (const alias of ['t3-code-direct', 't3_code_direct', 't3-code', 't3_code', 't3code']) {
    assert.throws(() => check(alias + '.pull_request_merge'), /receipt/)
    assert.throws(() => check('mcp__' + alias + '__pull_request_merge'), /receipt/)
    assert.throws(() => check('mcp_' + alias + '_pull_request_merge'), /receipt/)
  }
  for (const alias of ['t3_code-direct', 't3-code_direct', 'evil'])
    assert.throws(() => check(alias + '.pull_request_merge'), /Poteto main/)
})

test('deferred T3 calls enforce the direct tool rules', t => {
  const { s, cwd } = fixture(t)
  const call = (ToolName, args) => guard(s, { workspacePaths: [cwd], toolCall: {
    name: 'call_mcp_tool', args: { ServerName: 't3-code', ToolName, Arguments: JSON.stringify(args) },
  } })
  const invoke = (name, args) => call('tool_call', { name, arguments: args })
  call('tool_search', { query: 'pull_request' })
  invoke('pull_request_read', { number: 7 })
  assert.throws(() => invoke('pull_request_merge', merge), /receipt/)
  assert.throws(() => invoke('delegate_task', { isolation: 'shared' }), /worktree/)
  assert.throws(() => invoke('pull_request_read', { environmentId: 'remote' }), /Poteto main/)
  for (const name of ['tool_call', 'tool_search']) assert.throws(() => invoke(name, {}), /nested MCP/)
  for (const name of ['pull_request_create', 'apply_patch', 'run_command'])
    assert.throws(() => invoke(name, {}), /Poteto main/)
})

test('Antigravity summaries on deferred calls and merge arguments are metadata', t => {
  const { s, cwd } = fixture(t)
  const call = toolSummary => guard(s, { cwd, toolCall: {
    name: 'call_mcp_tool', args: { ServerName: 't3-code', ToolName: 'tool_call', toolSummary,
      Arguments: { name: ' pull_request_merge ', toolSummary, arguments: { ...merge, toolSummary } } },
  } })
  assert.throws(() => call('merge'), /receipt/)
  assert.throws(() => call(1), /Malformed/)
})

test('Antigravity checks the workspace when the hook runs in the plugin directory', t => {
  const { cwd, home } = fixture(t)
  const check = (workspacePaths, cwd) => JSON.parse(execFileSync(process.execPath, [
    join(import.meta.dirname, 'pretool.mjs'), 'antigravity',
  ], {
    cwd: import.meta.dirname, windowsHide: true,
    env: { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home, T3CODE_THREAD_ID: 'parent' },
    input: JSON.stringify({ cwd, workspacePaths, toolCall: { name: 'call_mcp_tool', args: {
      ServerName: 't3-code', ToolName: 'pull_request_merge', Arguments: merge,
    } } }),
  })).reason
  assert.match(check([cwd]), /receipt/)
  assert.match(check([cwd, home], cwd), /receipt/)
  assert.match(check([cwd], home), /project root/)
  for (const paths of [undefined, [], [home], [cwd, home]]) assert.match(check(paths), /project root/)
})

test('Antigravity bounded commands accept timeout metadata and refuse daemons', t => {
  const { s, cwd } = fixture(t)
  const CommandLine = 'node "' + join(import.meta.dirname, 'continuity.mjs') + '" status'
  const run = IsDaemon => guard(s, { cwd, workspacePaths: [cwd], toolCall: { name: 'run_command',
    args: { CommandLine, IsDaemon, NotificationTimeoutSeconds: 12 } } })
  run(false)
  assert.throws(() => run(true), /Poteto main/)
})

test('Antigravity can update the main checklist', t => {
  guard(fixture(t).s, { toolCall: { name: 'update_steps', args: {} } })
})

test('destructive operations are blocked for both mains and workers', t => {
  const { check, s, cwd } = writer(t)
  for (const input of [
    shell('terraform destroy', cwd),
    shell('git push --force-with-lease=refs/heads/a:' + 'a'.repeat(40) + ' origin HEAD:refs/heads/a', cwd),
    shell('git worktree remove "' + cwd + '"', cwd),
    { tool_name: 'apply_patch', cwd, tool_input: { command: '*** Delete File: file' } },
    { tool_name: 'delete_file', cwd },
  ]) {
    assert.throws(() => guard(s, input), /Poteto main/)
    assert.throws(() => check(input), /Blocked worker/)
  }
  assert.equal(s.read().gate, undefined)
})

function writer(t) {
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
  const assigned = { parent: 'parent', task: main, brief: { id: main.id, role: 'feature' }, worktreePath: null }
  const check = (input) => guard(child, input, undefined, { assigned })
  return { s, cwd, dir, main, child, check }
}

test('other MCP servers keep their own tool names and worker restrictions', t => {
  const { check, s } = writer(t)
  for (const ToolName of ['resolve-library-id', 'tool_call', 'delegate_task']) {
    for (const input of [
      { tool_name: 'mcp__other__' + ToolName },
      { tool_name: 'call_mcp_tool', tool_input: { ServerName: 'other', ToolName } },
    ]) {
      assert.throws(() => guard(s, input), /Poteto main/)
      if (ToolName === 'delegate_task') assert.throws(() => check(input), /delegation/)
      else check(input)
    }
  }
})

test('workers cannot schedule or start scheduled prompts', t => {
  const { check } = writer(t)
  for (const name of ['schedule_task', 'run_scheduled_task_now']) {
    assert.throws(() => check({ tool_name: 'mcp__t3_code_direct__' + name }), /delegation/)
    assert.throws(() => check({ tool_name: 'mcp__t3-code__tool_call', tool_input: { name } }), /delegation/)
  }
})

test('workers cannot start threads, delegate or merge through deferred T3 calls', t => {
  const { check } = writer(t)
  const invoke = args => check({ tool_name: 'mcp__t3-code__tool_call', tool_input: args })
  for (const name of ['pull_request_merge', 'delegate_task', 't3_thread_launch', 'create_threads'])
    assert.throws(() => invoke({ name: ' ' + name + ' ', arguments: {} }), /guarded|delegation/)
  for (const args of [{}, { name: 'tool_call' }, { name: 'call_mcp_tool' }, { name: '  ' },
    { name: 'pull_request_read', arguments: [] }, { name: 'pull_request_read', extra: true }])
    assert.throws(() => invoke(args), /Malformed/)
})

test('Antigravity workers can create a PR through T3', t => {
  const { check } = writer(t)
  const call = (ToolName, Arguments) => check({ toolCall: { name: 'call_mcp_tool',
    args: { ServerName: 't3-code', ToolName, Arguments } } })
  call('pull_request_create', {})
  call('tool_call', { name: 'pull_request_create', arguments: {}, toolSummary: 'create' })
  assert.throws(() => call('tool_call', { name: 'pull_request_merge', arguments: merge }), /guarded/)
})

test('worker lease fences the parent and expires on parent interruption', (t) => {
  const { s, cwd, dir, main, child, check } = writer(t)
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'x' }, cwd }
  assert.throws(() => guard(s, edit), /Poteto main/)
  check(edit)
  assert.throws(() => check(shell('git status', dir)), /outside/)
  assert.throws(() => check({ ...edit, tool_input: { file_path: join(dir, 'x') } }), /outside/)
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

test('all three provider hook formats deny a dangerous call and leave ordinary chats alone', (t) => {
  const { home, cwd, s } = fixture(t)
  const invoke = (provider, input, thread = 'parent') => {
    const env = {
      ...process.env,
      USERPROFILE: home,
      HOME: home,
      T3CODE_HOME: home,
      T3CODE_THREAD_ID: thread,
    }
    const args = [
      fileURLToPath(new URL('pretool.mjs', import.meta.url)),
      provider,
    ]
    const result = execFileSync(process.execPath, args, {
      env,
      cwd,
      encoding: 'utf8',
      input: JSON.stringify(input),
      windowsHide: true,
    })
    return JSON.parse(result || '{}')
  }
  for (const p of ['codex', 'claude', 'antigravity']) {
    const ag = p === 'antigravity'
    const input = ag
      ? {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'Remove-Item file' } },
          cwd,
        }
      : { hook_event_name: 'PreToolUse', ...shell('Remove-Item file', cwd) }
    const reply = invoke(p, input)
    assert.equal(ag ? reply.decision : reply.hookSpecificOutput?.permissionDecision, 'deny')
    assert.deepEqual(invoke(p, input, 'idle'), {})
    assert.equal(s.read().gate, undefined)
  }
})

test('only a clean separate verifier can attest the exact repository, PR, base and head', (t) => {
  const { s, cwd, home, main, dir } = fixture(t)
  const work = join(home, 'verifier')
  const config = gitFixture(home, cwd, work)
  useGitConfig(t, config)
  const git = (...args) =>
    execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', 'https://github.com/fixture/repo.git')
  const commit = () =>
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    )
  commit()
  const base = git('rev-parse', 'HEAD')
  commit()
  const head = git('rev-parse', 'HEAD')
  git('worktree', 'add', '-q', '--detach', work, head)
  const t3 = t3Fixture(home)
  t3.open('parent')
  t3.turn('parent')
  t3.delegate('parent', 'child', 'CONTINUITY parent ' + main.id + ' verifier')
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('continuity.mjs', import.meta.url)), ...args,
  ], {
    cwd: work, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home, T3CODE_THREAD_ID: 'child' },
  }))
  const worker = cli('worker', 'parent', main.id, 'verifier', 'verify', work).active
  const record = (verdict) =>
    cli('attest', worker.id, 'fixture/repo', '7', 'main', head, base, verdict)
  const input = {
    tool_name: 't3-code.pull_request_merge', cwd,
    tool_input: { repository: 'fixture/repo', number: 7, expectedHeadSha: head, method: 'squash' },
  }
  const run = (facts = {}) =>
    guard(s, input, () => ({
      number: 7,
      url: 'https://github.com/fixture/repo/pull/7',
      state: 'OPEN',
      isDraft: false,
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      headRefOid: head,
      baseRefName: 'main',
      baseRefOid: base,
      ...facts,
    }))
  assert.throws(() => run(), /receipt/)
  record('FAIL')
  assert.throws(() => run(), /receipt/)
  assert.throws(() => record('PASS'), /target/)
  const key = 'fixture/repo#7'
  const file = 'suite.mjs'
  const target = { head, base, baseName: 'main', suites: [file], runs: {} }
  s.updateGate(main.id, () => ({ targets: { [key]: target } }))
  const child = store(dir, 'child')
  let serial = 0
  const start = () => child.updateRuns(worker.id, gate => {
    const id = ++serial
    gate.targets[key].runs[file] = { id, verifier: worker.id, argv: ['node', '--test', file], startedAt: Date.now() }
    return { keys: [key], id, verifier: worker.id, cwd: work, head }
  })
  const summary = (pass, fail) => [
    '# tests ' + (pass + fail), '# suites 0', '# pass ' + pass, '# fail ' + fail,
    '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 2.01', '',
  ].join('\n')
  for (const [exitCode, stdout] of [[1, summary(1, 0)], [0, summary(0, 0)], [0, 'no summary'],
    [0, summary(1, 0) + summary(0, 1)], [0, summary(1, 0) + 'truncated']]) {
    completeRun(child, start(), file, { exitCode, stdout })
    assert.throws(() => record('PASS'), /suite.mjs/)
  }
  const late = start()
  start()
  completeRun(child, late, file, { exitCode: 0, stdout: summary(1, 0) })
  assert.throws(() => record('PASS'), /suite.mjs/)
  completeRun(child, start(), file, { exitCode: 0, stdout: summary(0, 1) + summary(1, 0) })
  record('PASS')
  const gate = s.read().gate
  s.updateGate(main.id, value => {
    value.targets[key].runs[file].verifier = 'another-worker'
    return value
  })
  assert.throws(() => record('PASS'), /suite.mjs/)
  assert.throws(() => run(), /suite.mjs/)
  s.updateGate(main.id, value => {
    value.receipts[key].runs = gate.targets[key].runs
    delete value.targets[key].runs
    return value
  })
  assert.throws(() => run(), /target/)
  assert.throws(() => record('PASS'), /target/)
  s.updateGate(main.id, () => gate)
  assert.throws(() => run({ headRefOid: base }), /exact/)
  assert.throws(() => run({ baseRefOid: head }), /exact/)
  assert.throws(() => run({ baseRefName: 'parent' }), /destination/)
  input.tool_input.toolSummary = 'first merge request'
  assert.throws(() => run(), /approve pstack/)
  assert.equal(s.read().gate.pending.key, key)
  approve(s, 'approve pstack ' + s.read().gate.pending.code)
  input.tool_input.repository = 'Fixture/REPO'
  input.tool_input.toolSummary = 'retry merge'
  input.tool_name = 'mcp__t3_code_direct__pull_request_merge'
  run()
  writeFileSync(join(work, 'dirty'), 'x')
  assert.throws(() => record('PASS'), /clean/)
})
