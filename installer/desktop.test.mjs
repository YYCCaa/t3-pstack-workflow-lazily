// test-environment: host
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { t3Fixture } from '../continuity/t3-fixture.mjs'

const exe = process.argv[2] || process.env.T3_PSTACK_SETUP
const json = path => JSON.parse(readFileSync(path, 'utf8'))

function install(home, env, bundled) {
  writeFileSync(join(home, 'isolated-test'), '')
  mkdirSync(env.LOCALAPPDATA, { recursive: true })
  mkdirSync(env.APPDATA, { recursive: true })
  const setup = spawnSync(resolve(exe), ['--isolated'], {
    cwd: home, env, windowsHide: true, timeout: 240000, encoding: 'utf8',
  })
  if (setup.error) throw setup.error
  assert.equal(setup.status, 0, setup.stdout + setup.stderr)
  assert.match(setup.stdout, /Setup complete/)
  assert.match(setup.stdout, /no pairing/)
  assert.equal(existsSync(join(home, '.t3-mxc/worker-service.json')), false)
  const root = join(env.LOCALAPPDATA, 'Programs/T3WorkerSandbox')
  const release = readFileSync(join(root, 'ops/pstack-release.txt'), 'utf8').trim()
  const dir = join(root, 'releases/pstack-' + release)
  const { version } = json(join(dir, 'plugin/.codex-plugin/plugin.json'))
  const profile = createHash('sha256').update('antigravity').digest('hex')
  return {
    node: bundled ? join(dir, 'bin/node.exe') : process.execPath,
    codex: join(home, '.codex/plugins/cache/t3-pstack/t3-pstack', version),
    claude: join(home, '.local/share/t3-pstack/plugin'),
    antigravity: join(home, '.t3/userdata/providers/antigravity', profile, 'config/plugins/t3-pstack'),
  }
}

function desktop(provider, plugins, thread, cwd, env) {
  const { node } = plugins
  const plugin = plugins[provider]
  const executable = node === process.execPath ? 'node' : '"' + node.replaceAll('\\', '/') + '"'
  const ag = provider === 'antigravity'
  const manifest = { codex: 'hooks/codex-hooks.json', claude: 'hooks/hooks.json', antigravity: 'hooks.json' }
  const hooks = json(join(plugin, manifest[provider]))[ag ? 't3-pstack' : 'hooks']
  const pre = hooks.PreToolUse.filter(group => !group.matcher || group.matcher === '*')
    .flatMap(group => group.hooks).filter(h => h.command.includes('pretool.mjs'))
  assert.equal(pre.length, 1)
  const script = ag ? './hooks/pretool.mjs' : '"${CLAUDE_PLUGIN_ROOT}/hooks/pretool.mjs"'
  assert.equal(provider === 'codex' ? pre[0].commandWindows : pre[0].command,
    executable + ' --no-warnings ' + script + ' ' + provider)
  const cli = join(plugin, 'hooks/continuity.mjs')
  const native = 'native:' + thread
  function hook(name, args) {
    const input = ag
      ? { hookEventName: 'PreToolUse', conversationId: native, cwd, workspacePaths: [cwd], toolCall: { name, args } }
      : { hook_event_name: 'PreToolUse', session_id: native, cwd, tool_name: name, tool_input: args }
    const reply = JSON.parse(execFileSync(node,
      ['--no-warnings', join(plugin, 'hooks/pretool.mjs'), provider],
      { env, cwd: ag ? plugin : cwd, input: JSON.stringify(input), windowsHide: true }))
    if (Object.keys(reply).length === 0) return
    assert.equal(ag ? reply.decision : reply.hookSpecificOutput.permissionDecision, 'deny')
    return ag ? reply.reason : reply.hookSpecificOutput.permissionDecisionReason
  }
  function check(command) {
    if (ag) return hook('run_command', { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'Check report' })
    if (provider === 'codex') return hook('exec_command', { cmd: command, workdir: cwd, max_output_tokens: 10000 })
    return hook('Bash', { command })
  }
  const bash = provider === 'claude'
  const prefix = (bash || executable === 'node' ? '' : '& ') + executable + ' "' + cli.replaceAll('\\', '/') + '" '
  function run(args, failure) {
    const command = prefix + args.map((arg, i) =>
      arg.includes(' ') || (args[0] === 'read' && i === 1) || (args[0] === 'audit' && i === 2)
        ? '"' + arg + '"' : arg).join(' ')
    assert.equal(check(command), undefined)
    const shell = bash ? join(env.ProgramFiles, 'Git/bin/bash.exe') : 'pwsh'
    const launch = bash ? ['--noprofile', '--norc', '-c', command] : ['-NoProfile', '-NonInteractive', '-Command', command]
    const result = spawnSync(args[0] === 'worker' ? shell : node, args[0] === 'worker' ? launch : [cli, ...args], {
      cwd, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true, timeout: 60000,
    })
    if (result.error) throw result.error
    assert.equal(result.status, failure ? 1 : 0, result.stderr.toString())
    if (failure) assert.match(result.stderr.toString(), failure)
    return result.stdout
  }
  return { hook, check, prefix, run }
}

function project(home, setupEnv, key, file, source) {
  const env = { ...setupEnv, T3CODE_HOME: join(home, '.t3-' + key) }
  const t3 = t3Fixture(env.T3CODE_HOME)
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, windowsHide: true, encoding: 'utf8' })
  const repo = join(home, 'project-' + key)
  git(home, 'init', '-b', 'base', repo)
  git(repo, 'config', 'core.autocrlf', 'false')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, file), source)
  writeFileSync(join(repo, 'read-only.test.mjs'), [
    '// test-environment: mxc',
    "import assert from 'node:assert/strict'",
    "import fs from 'node:fs'",
    `assert.throws(() => fs.appendFileSync('${file}', 'changed'), {code: /EACCES|EPERM/})`,
    "assert.throws(() => fs.writeFileSync('new-file', 'changed'), {code: /EACCES|EPERM/})",
    "assert.equal(process.env.T3CODE_THREAD_ID, undefined)",
    "console.log('MXC checked')",
  ].join('\n'))
  git(repo, 'add', file, 'read-only.test.mjs')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'base')
  const parent = 'parent-' + key
  t3.open(parent)
  t3.project(parent, repo)
  const dispatchRun = t3.turn(parent)
  return { env, t3, git, repo, parent, dispatchRun }
}

function mainProbes(provider, { hook, check, prefix }, path, source) {
  const patch = ['*** Begin Patch', '*** Update File: src/file.mjs', '@@',
    '-' + source.toString().trim(), '+export default 1', '*** End Patch'].join('\n')
  const edits = {
    codex: [
      ['apply_patch', { command: patch }],
      ['apply_patch', { patch }],
      ['apply_patch', { input: patch }],
    ],
    claude: [
      ['Edit', { file_path: path, old_string: source.toString(), new_string: 'export default 1' }],
      ['Write', { file_path: path, content: 'export default 1' }],
      ['MultiEdit', { file_path: path, edits: [{ old_string: source.toString(), new_string: 'export default 1' }] }],
    ],
    antigravity: [
      ['edit_file', { Path: path, OldString: source.toString(), NewString: 'export default 1' }],
      ['write_file', { Path: path, Content: 'export default 1' }],
      ['write_to_file', { TargetFile: path, CodeContent: 'export default 1', Overwrite: true }],
      ['replace_file_content', { TargetFile: path, TargetContent: source.toString(), ReplacementContent: 'export default 1' }],
      ['multi_replace_file_content', { TargetFile: path, ReplacementChunks: [
        { StartLine: 1, EndLine: 1, TargetContent: source.toString(), ReplacementContent: 'export default 1' },
      ] }],
    ],
  }
  // Only submit PreToolUse requests. Never execute the proposed writes.
  const handle = '[System.IO.File]::OpenWrite("' + path + '").Dispose()'
  return [
    ...edits[provider].map(([tool, args]) => [tool + ' ' + Object.keys(args)[0], () => hook(tool, args)]),
    ['PowerShell write handle', () => hook('PowerShell', { command: handle })],
    ['native shell write handle', () => check(handle)],
    ['arbitrary shell', () => check('node -e "console.log(42)"')],
    ['chained status', () => check(prefix + 'status && git status')],
    ['unknown tool', () => hook('unknown_tool', {})],
  ]
}

function dispatch(provider, hook) {
  const args = { task: 'Implement change', role: 'implementation', isolation: 'worktree', clientRequestId: 'job' }
  if (provider === 'antigravity')
    return hook('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: args })
  return hook(provider === 'codex' ? 'mcp__t3_code_direct__delegate_task' : 'mcp__t3-code__delegate_task', args)
}

async function mainChecks(t, home, setupEnv, plugins, provider, full) {
  const file = 'src/file.mjs'
  const source = Buffer.from('export default 0\n')
  const { env, t3, git, repo, parent } = project(home, setupEnv, 'main-' + provider, file, source)
  const base = git(repo, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(repo, '.gitignore'), '/.audit/poteto/\n')
  git(repo, 'add', '.gitignore')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'Ignore audit files')
  const main = desktop(provider, plugins, parent, repo, env)
  const { hook, check, prefix, run } = main
  const probes = mainProbes(provider, main, join(repo, file), source)
  await t.test('ordinary desktop permits native tools', () => {
    assert.equal(JSON.parse(run(['status'])).active, null)
    for (const [name, probe] of probes) assert.equal(probe(), undefined, name)
  })
  const { active } = JSON.parse(run(['begin', 'Inspect sources']))
  assert.equal(active.kind, 'main')
  await t.test('active main denies edits, shell and unknown tools', () => {
    const allowed = probes.filter(([, probe]) => !probe()).map(([name]) => name)
    assert.deepEqual(allowed, [], 'Unexpectedly allowed by PreToolUse')
  })
  await t.test('active main can dispatch a worktree and inspect status', () => {
    assert.equal(dispatch(provider, hook), undefined)
    assert.equal(JSON.parse(run(['status'])).active.id, active.id)
  })
  await t.test('active main can read project files and installed guides', () => {
    assert.deepEqual(run(['read', file]), source)
    for (const [name, path] of [
      ['dispatch', 'skills/poteto-mode/dispatch.md'],
      ['worker', 'skills/poteto-mode/worker.md'],
      ['skill', 'skills/poteto-mode/SKILL.md'],
      ['agent', 'agents/poteto-agent.md'],
    ]) assert.deepEqual(run(['guide', name]), readFileSync(join(plugins[provider], path)))
  })
  await t.test('active main hook accepts standalone verify and audit', () => {
    assert.equal(check(prefix + 'verify git status'), undefined)
    assert.equal(check(prefix + 'audit plan.md "plain text"'), undefined)
  })
  if (full) await t.test('active main can verify in MXC', () => {
    assert.match(run(['verify', 'git', 'status']).toString(), /On branch base/)
    assert.match(run(['verify', 'git', 'diff', base, 'HEAD']).toString(), /\+\/\.audit\/poteto\//)
    assert.match(run(['verify', 'node', '--test', 'read-only.test.mjs']).toString(), /MXC checked/)
  })
  if (full) await t.test('active main can write only its ignored audit files', () => {
    function audit(name, text, expected) {
      const { path } = JSON.parse(run(['audit', name, text]))
      assert.equal(path, '.audit/poteto/' + active.id + '/' + name)
      assert.equal(readFileSync(join(repo, path), 'utf8').replace(/\r?\n$/, ''), expected)
    }
    audit('plan.md', 'plain text', 'plain text')
    audit('plan.md', 'first\\nsecond', 'first\nsecond')
    audit('resume.md', 'next step', 'next step')
    audit('decisions.tsv', '1\\tfirst\\n', '1\tfirst')
    audit('decisions.tsv', '2\\tsecond\\n', '1\tfirst\n2\tsecond')
    audit('evidence/name.txt', 'checked', 'checked')
    audit('scratch/name.txt', 'temporary', 'temporary')
    assert.match(check(prefix + 'audit src/file.mjs "changed"'), /\S/)
    assert.match(check(prefix + 'audit plan.md "a;b"'), /\S/)
    assert.match(check(prefix + 'audit plan.md "' + 'é'.repeat(2049) + '"'), /\S/)
  })
  await t.test('finish restores ordinary desktop access', () => {
    assert.equal(JSON.parse(run(['finish', active.id])).finished, true)
    assert.equal(probes[0][1](), undefined)
    assert.deepEqual(readFileSync(join(repo, file)), source)
    assert.equal(git(repo, 'status', '--porcelain', '-uall'), '')
  })
  t3.end(parent)
}

for (const bundled of [false, true]) test((bundled ? 'Bundled Node' : 'Node on PATH') + ' with installed desktop hooks and MXC', {
  skip: !exe && 'Pass the setup executable to node installer/desktop.test.mjs',
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'pstack desktop '))
  t.after(() => {
    assert.equal(dirname(realpathSync.native(home)), realpathSync.native(tmpdir()))
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const { SystemRoot, PATH, PATHEXT, TEMP, TMP, ComSpec, ProgramFiles } = process.env
  const setupEnv = { SystemRoot, PATH, PATHEXT, TEMP, TMP, ComSpec, ProgramFiles, USERPROFILE: home, HOME: home,
    LOCALAPPDATA: join(home, 'AppData/Local'), APPDATA: join(home, 'AppData/Roaming') }
  if (bundled) setupEnv.PATH = PATH.split(';').filter(dir => !existsSync(join(dir, 'node.exe'))).join(';')
  const plugins = install(home, setupEnv, bundled)
  for (const provider of ['codex', 'claude', 'antigravity'])
    await t.test('Desktop main ' + provider, t =>
      mainChecks(t, home, setupEnv, plugins, provider, !bundled && provider === 'codex'))
  const file = 'src/test file.mjs'
  const source = Buffer.from('throw Error("never execute this source")\n')
  for (const ordinary of [true, false]) for (const [host, provider, role, folder] of [
    ['antigravity', 'codex', 'review', 'auditor'],
    ['antigravity', 'codex', 'test', 'tester'],
    ['codex', 'claude', 'review', 'auditor'],
    ['codex', 'claude', 'test', 'tester'],
    ['claude', 'antigravity', 'review', 'auditor'],
    ['claude', 'antigravity', 'test', 'tester'],
  ]) await t.test((ordinary ? 'Plain desktop ' : 'Poteto ') + host + ' delegates ' + role + ' to ' + provider, () => {
    const key = (ordinary ? 'plain-' : 'poteto-') + provider + '-' + role
    const { env, t3, git, repo, parent, dispatchRun } = project(home, setupEnv, key, file, source)
    if (!ordinary) {
      git(repo, 'remote', 'add', 'origin', 'https://github.com/fixture/repo.git')
      git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'head')
    }
    const tree = join(home, key)
    git(repo, 'worktree', 'add', '-b', key, tree)
    const main = (...args) => JSON.parse(execFileSync(plugins.node,
      [join(plugins[host], 'hooks/continuity.mjs'), ...args],
      { cwd: repo, env: { ...env, T3CODE_THREAD_ID: parent }, windowsHide: true, stdio: 'pipe' }))
    const { active } = ordinary ? main('status') : main('begin', 'Inspect sources')
    const guide = join(plugins[host], 'skills/poteto-mode/worker.md')
    const thread = t3.desktop(parent, key, role, tree, 'Read ' + guide, host)
    const { hook, check, prefix, run } = desktop(provider, plugins, thread, tree, env)
    const denial = check(prefix + 'read "' + file + '"')
    assert.match(denial, /Register/)
    if (bundled) {
      assert.ok(denial.includes(prefix + 'worker'))
      assert.match(check(prefix.replace('node.exe', 'other.exe') + 'worker'), /Register/)
      assert.match(check(prefix + 'worker && git status'), /Register/)
    }
    assert.match(check('node "' + join(plugins[host], 'hooks/continuity.mjs') + '" worker'), /Register/)
    if (provider === 'claude') assert.equal(hook('Read', { file_path: guide }), undefined)
    if (provider === 'antigravity') {
      assert.equal(hook('view_file', { Path: guide }), undefined)
      assert.match(hook('run_command', { CommandLine: prefix + 'worker', unknown: true }), /Register/)
    }
    if (ordinary) assert.equal(active, null)
    else assert.deepEqual(main('status').workers, [])
    const record = JSON.parse(run(['worker'])).active
    assert.equal(record.readOnly, true)
    assert.equal(record.role, folder)
    assert.equal(record.parentId, ordinary ? dispatchRun : active.id)
    assert.equal(record.cwd, tree)
    t3.end(parent)
    t3.run(`INSERT INTO orchestration_v2_projection_turn_items
      SELECT thread_id, ?, type, status, payload_json, 2 FROM orchestration_v2_projection_turn_items`, t3.turn(parent))
    assert.equal(JSON.parse(run(['worker'])).active.id, record.id)
    if (ordinary) assert.equal(main('status').active, null)
    else assert.equal(main('status').workers[0].id, record.id)
    assert.equal(JSON.parse(run(['status'])).revoked, false)
    assert.deepEqual(run(['guide', 'worker']), readFileSync(guide))
    if (provider === 'codex') {
      assert.deepEqual(run(['guide', 'agent']), readFileSync(join(plugins.codex, 'agents/poteto-agent.md')))
      assert.deepEqual(run(['guide', 'skill']), readFileSync(join(plugins.codex, 'skills/poteto-mode/SKILL.md')))
    }
    assert.match(check('git diff'), /read-only/)
    assert.match(check(prefix + 'read "' + file + '" > copy'), /read-only/)
    assert.match(hook('apply_patch', { patch: 'change' }), /read-only/)
    assert.deepEqual(run(['read', file]), source)
    if (ordinary) {
      assert.match(run(['verify', 'git', 'show', '--stat', 'HEAD']).toString(), /read-only.test.mjs/)
      assert.match(run(['verify', 'node', '--test', 'read-only.test.mjs']).toString(), /MXC checked/)
      assert.match(check(prefix + 'verify git status && git status'), /read-only/)
    } else {
      const head = git(repo, 'rev-parse', 'HEAD').trim()
      const base = git(repo, 'rev-parse', 'HEAD^').trim()
      const target = ['fixture/repo', '3', 'base', head, base]
      main('require', active.id, ...target, 'read-only.test.mjs')
      const attest = ['attest', record.id, ...target, 'PASS+NOTES']
      run(attest, /Missing or failing verification runs/)
      assert.match(run(['verify', 'node', '--test', 'read-only.test.mjs']).toString(), /MXC checked/)
      run(attest)
      const { receipts, targets } = main('status').active.gate
      const receipt = receipts['fixture/repo#3']
      assert.equal(receipt.verifier, record.id)
      assert.equal(receipt.runs, undefined)
      const result = targets['fixture/repo#3'].runs['read-only.test.mjs']
      assert.equal(result.verifier, record.id)
      assert.equal(result.pass, 1)
    }
    assert.equal(JSON.parse(run(['save', record.id, 'Read source', 'Write report'])).saved, record.id)
    const report = provider + ' verified UTF-8 ✓'
    const { path } = JSON.parse(run(['artifact', 'checks.txt', report]))
    const stamp = new Date(record.createdAt).toISOString().replaceAll(':', '-')
    assert.equal(path, [folder, record.id, 't3-delegated-task', stamp, 'checks.txt'].join('/'))
    assert.deepEqual(readFileSync(join(repo, path)), Buffer.from(report))
    run(['artifact', 'checks.txt', 'do not overwrite'], /Artifact creation failed/)
    assert.deepEqual(readFileSync(join(repo, path)), Buffer.from(report))
    assert.equal(git(tree, 'status', '--porcelain', '-uall'), '')
    assert.equal(git(repo, 'status', '--porcelain', '-uall').trimEnd(), '?? ' + path)
    assert.deepEqual(readFileSync(join(repo, file)), source)
    assert.deepEqual(readFileSync(join(tree, file)), source)
    assert.equal(JSON.parse(run(['finish', record.id])).finished, true)
    assert.match(check(prefix + 'artifact other.txt "blocked"'), /Register/)
    t3.end(thread)
    if (!ordinary) assert.equal(main('finish', active.id).finished, true)
    t3.end(parent)
  })
})
