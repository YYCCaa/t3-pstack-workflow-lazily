import test from 'node:test'
import assert from 'node:assert/strict'
import { exec, execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  cpSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { store } from './store.mjs'
import { assignment } from './t3.mjs'
import { t3Fixture } from './t3-fixture.mjs'
import { aim, open, release } from './landing.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, 'continuity.mjs')
const providers = ['codex', 'claude', 'antigravity']

function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'pstack-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(home, 'repo')
  const tree = join(home, 'tree')
  for (const dir of [repo, tree, join(home, '.config/t3-pstack')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, '.config/t3-pstack/models.md'), 'feature: pinned/model')
  const t3 = t3Fixture(home)
  const env = { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home, LOCALAPPDATA: home }
  for (const key of ['T3CODE_THREAD_ID', 'XDG_CONFIG_HOME']) delete env[key]
  const state = join(home, '.local/state/t3-pstack/continuity')

  function agent(provider, thread, cwd, extra = {}) {
    const ag = provider === 'antigravity'
    const native = 'native:' + thread
    const names = ag
      ? { shell: 'run_command', edit: 'edit_file', read: 'read_file' }
      : { shell: 'Bash', edit: 'Edit', read: 'Read' }
    async function call(tool, args = {}) {
      const payload = ag
        ? { hookEventName: 'PreToolUse', conversationId: native, toolCall: { name: tool, args } }
        : { hook_event_name: 'PreToolUse', session_id: native, tool_name: tool, tool_input: args, cwd }
      const run = promisify(execFile)(process.execPath, [join(here, 'pretool.mjs'), provider], {
        env: extra.session_id ? { ...env, T3CODE_THREAD_ID: thread } : env,
        cwd,
        windowsHide: true,
      })
      run.child.stdin.end(JSON.stringify({ ...payload, ...extra }))
      const reply = JSON.parse((await run).stdout)
      return reply.reason ?? reply.hookSpecificOutput?.permissionDecisionReason ?? null
    }
    const check = (command) => call(names.shell, ag ? { CommandLine: command, Cwd: cwd } : { command })
    return {
      call,
      check,
      async confirm() {
        t3.question(thread, provider)
        return this.run('source', 'main')
      },
      edit: () => call(names.edit, ag ? { Path: join(cwd, 'file') } : { file_path: join(cwd, 'file') }),
      read: () => call(names.read, { [ag ? 'Path' : 'file_path']: join(cwd, 'file') }),
      dispatch: () => call('mcp__t3-code__delegate_task', {
        task: 'x', clientRequestId: 'job', role: 'implementation', isolation: 'shared',
      }),
      async run(...words) {
        const command = `node --no-warnings "${cli}" ` + words.map((word) => `"${word}"`).join(' ')
        assert.equal(await check(command), null)
        const { stdout } = await promisify(exec)(command, {
          cwd,
          env: { ...env, T3CODE_THREAD_ID: thread },
          windowsHide: true,
        })
        return JSON.parse(stdout)
      },
    }
  }

  async function parent(provider = 'codex') {
    t3.open('p')
    t3.project('p', repo)
    t3.turn('p', 'user', 'work on main')
    const event = name => {
      const payload = provider === 'antigravity'
        ? { hookEventName: name, conversationId: 'native:p', invocationNum: 0 }
        : { hook_event_name: name, session_id: 'native:p' }
      return execFileSync(process.execPath, [cli, 'hook', provider], {
        env, cwd: repo, input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
      })
    }
    const main = agent(provider, 'p', repo)
    const { active, message, offCommand } = await main.run('begin', 'ship it')
    function child(thread, cwd = repo, role = 'feature', parentId = active.id) {
      t3.delegate('p', thread, `Act as a worker.\nCONTINUITY p ${parentId} ${role}\nGoal: build`)
      const worker = agent(provider, thread, cwd)
      worker.register = async (...access) =>
        (await worker.run('worker', 'p', parentId, role, 'build', cwd, ...access)).active
      return worker
    }
    return { main, id: active.id, child, message, offCommand, event }
  }
  const record = (thread) => store(state, thread).read()
  return { t3, home, repo, tree, state, agent, parent, record, env }
}

function init(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', windowsHide: true })
  git('init', '-b', 'main')
  git('-c', 'user.name=Test', '-c', 'user.email=local@example.org', 'commit', '--allow-empty', '-m', 'base')
  return git
}

for (const provider of ['codex', 'claude']) test(provider + ' source needs an answered card for the offered branch and start', async t => {
  const { t3, repo, agent, parent } = fixture(t)
  const git = init(repo), { main } = await parent(provider)
  git('branch', 'feature')
  t3.question('other', provider)
  t3.assistant('p', 'Use main?')
  t3.turn('p', 'user', 'main')
  const refused = /No confirmed choice/
  await assert.rejects(main.run('source', 'main'), refused)
  await assert.rejects(main.run('source', 'main', 'work on main'), /Expected source BRANCH/)
  for (const status of ['dismissed', 'cancelled', 'completed']) {
    t3.question('p', provider, status === 'completed' ? '' : 'main', ['main'], 'Choose?', status)
    await assert.rejects(main.run('source', 'main'), refused)
  }
  t3.question('p', provider, 'feature', ['main (Recommended)', 'feature'])
  await assert.rejects(main.run('source', 'main'), refused)
  assert.equal((await main.run('source', 'feature')).source, 'feature')
  await assert.rejects(main.run('source', 'feature'), refused)
  t3.question('p', provider, 'the recommended one', ['main (Recommended)', 'feature'])
  assert.equal((await main.run('source', 'Main')).source, 'main')
  t3.question('p', provider, 'demo/integration (Recommended)', ['demo/integration (Recommended)'], 'Start from main?')
  await assert.rejects(main.run('source', 'demo/integration', '--from', 'feature'), refused)
  await assert.rejects(main.run('source', 'demo', '--from', 'main'), refused)
  const pick = await main.run('source', 'demo/integration', '--from', 'main')
  assert.equal(pick.tip, git('rev-parse', 'main').toString().trim())
  const worker = agent(provider, t3.desktop('p', 'picked', 'implementation', 'build', provider), repo)
  const { active } = await worker.run('worker')
  assert.equal(git('-C', active.cwd, 'rev-parse', '--symbolic-full-name', '@{u}').toString().trim(), 'refs/heads/demo/integration')
  await assert.rejects(worker.run('source', 'main'), /Only the main chat/)
})

test('Antigravity source waits for the user after the assistant offers the branch', async t => {
  const { t3, repo, parent } = fixture(t)
  init(repo)
  const { main } = await parent('antigravity')
  t3.question('p', 'antigravity', null, ['not-main'])
  t3.turn('p', 'user', 'main')
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
  t3.assistant('p', 'Use main?')
  t3.turn('p', 'agent', 'yes')
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
  t3.question('p', 'antigravity', 'the first one')
  assert.equal((await main.run('source', 'main')).source, 'main')
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
})

test('release requires a fresh question before picking again', async t => {
  const { repo, parent } = fixture(t)
  init(repo)
  const { main } = await parent()
  await main.confirm()
  release(aim(open(repo), 'main'))
  assert.equal((await main.run('source')).source, undefined)
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
  assert.equal((await main.confirm()).source, 'main')
})

test('Antigravity accepts the whole assistant turn before a reply', async t => {
  const { repo, parent, t3 } = fixture(t)
  init(repo)
  const { main } = await parent('antigravity')
  t3.question('p', 'antigravity', null, ['topic'])
  t3.assistant('p', 'Start from main?')
  t3.turn('p', 'user', 'yes')
  assert.equal((await main.run('source', 'topic', '--from', 'main')).source, 'topic')
})

test('Antigravity ignores replies before mode activation', async t => {
  const { repo, agent, t3 } = fixture(t)
  init(repo)
  t3.open('p')
  t3.project('p', repo)
  t3.question('p', 'antigravity', 'yes')
  const main = agent('antigravity', 'p', repo)
  await main.run('begin', 'start')
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
})

test('Antigravity mode commands do not confirm a branch', async t => {
  const { repo, parent, t3 } = fixture(t)
  init(repo)
  const { main } = await parent('antigravity')
  for (const command of ['/poteto-mode work', '$t3-pstack:poteto-mode off p']) {
    t3.question('p', 'antigravity', command)
    await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
  }
  t3.turn('p', 'user', 'yes')
  await assert.rejects(main.run('source', 'main'), /No confirmed choice/)
})

test('Codex functions.exec refuses release and override in ordinary and active chats', async t => {
  const { repo, agent, t3 } = fixture(t)
  init(repo)
  t3.open('chat')
  t3.project('chat', repo)
  const main = agent('codex', 'chat', repo)
  for (const active of [false, true]) {
    if (active) { await main.run('begin', 'ship it'); await main.confirm() }
    const call = action => main.call('functions.exec', { code: 'await tools.exec_command({cmd: "node landing.mjs ' + action + '"})' })
    for (const action of ['override topic reason', 'release main']) assert.match(await call(action), /Only the user.*own terminal/)
    assert.equal(await call('show topic'), null)
  }
})

for (const provider of providers) {
  test(provider + ' blocks native delegation before a pick and inside a worker', async t => {
    const { repo, parent, t3, agent } = fixture(t)
    init(repo)
    const { main } = await parent(provider)
    const tools = { claude: ['Agent', 'Task'], codex: ['spawn_agent'], antigravity: ['invoke_subagent', 'run_workflow', 'swarm'] }
    for (const tool of tools[provider]) assert.match(await main.call(tool), /question tool.*source BRANCH/, tool)
    await main.confirm()
    const worker = agent(provider, t3.desktop('p', 'native', 'implementation', 'build', provider), repo)
    await worker.run('worker')
    for (const tool of tools[provider]) assert.match(await worker.call(tool), /delegation/, tool)
  })

  test(provider + ' keeps the main guard and status across turns until the user exits', async t => {
    const { parent, t3, repo, record } = fixture(t)
    const { main, id, child, event } = await parent(provider)
    event('Stop')
    if (provider === 'codex') event('Interrupt')
    assert.match(event(provider === 'antigravity' ? 'PreInvocation' : 'UserPromptSubmit'), /current user request/)
    assert.equal((await main.run('status')).active.id, id)
    writeFileSync(join(repo, 'probe.mjs'), '')
    const probe = () => provider === 'codex'
      ? main.call('functions.exec', { code: 'await tools.exec_command({cmd:"node probe.mjs"})' })
      : main.check('node probe.mjs')
    assert.match(await probe(), /Give the probe or edit to a worker/)
    assert.equal(await main.check('node -e "console.log(1)"'), null)
    const next = (await main.run('begin', 'another goal')).active
    assert.equal(next.goal, 'another goal')
    assert.match(await probe(), /untracked script/)
    const worker = child(randomUUID(), repo, 'feature', next.id)
    const active = await worker.register()
    t3.message('p', '/poteto-mode off ' + active.thread)
    assert.match(event(provider === 'antigravity' ? 'PreInvocation' : 'UserPromptSubmit'), /no active/i)
    assert.equal(record(active.thread).id, active.id)
    assert.equal(await worker.read(), null)
    t3.message('p', '/poteto-mode off')
    assert.match(event(provider === 'antigravity' ? 'PreInvocation' : 'UserPromptSubmit'), /off.*thread p/)
    assert.match(await worker.read(), /revoked|cancelled or replaced/i)
    assert.equal(await probe(), null)
  })

  test(provider + ' applies only the newest user off command to the named main thread', async t => {
    const { t3, env, repo, state, record, agent } = fixture(t)
    const thread = randomUUID(), other = randomUUID()
    t3.open(thread)
    t3.open(other)
    const main = agent(provider, thread, repo)
    const { active, offCommand } = await main.run('begin', 'first')
    const command = provider === 'antigravity' ? '/poteto-mode off' :
      provider === 'codex' ? '$t3-pstack:poteto-mode off' : '/t3-pstack:poteto-mode off'
    const submit = (invocationNum = 0) => {
      const payload = provider === 'antigravity'
        ? { hookEventName: 'PreInvocation', conversationId: 'native:' + thread, invocationNum }
        : { hook_event_name: 'UserPromptSubmit', session_id: 'native:' + thread, prompt: offCommand }
      const output = execFileSync(process.execPath, [cli, 'hook', provider], {
        env, cwd: repo, input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
      })
      const reply = JSON.parse(output || '{}')
      return reply.injectSteps?.[0].systemMessage.systemMessage ?? reply.hookSpecificOutput?.additionalContext
    }
    t3.message(thread, offCommand, { createdAt: new Date(active.createdAt - 1).toISOString() })
    assert.match(submit(), /stays on/)
    t3.message(thread, command, { createdBy: 'agent' })
    assert.match(submit(), /current user request/)
    t3.message(thread, command)
    for (const text of ['stop Poteto mode', '"' + offCommand + '"', command + ' please', command + ' bad-id', offCommand + ' now']) {
      t3.message(thread, text)
      assert.match(submit(), /current user request/, text)
    }
    t3.message(thread, '  ' + command + ' ' + thread + '  ')
    if (provider === 'antigravity') {
      submit(1)
      assert.equal(record(thread).id, active.id)
    }
    assert.match(submit(), new RegExp('off.*' + thread + '.*do not run begin.*one sentence', 'i'))
    assert.equal(record(thread), null)
    assert.match(submit(), /no active/i)
    await assert.rejects(main.run('begin', 'wrong'), /off command/)
    store(state, other).begin({ goal: 'other', cwd: repo })
    t3.message(thread, command + ' ' + other)
    assert.match(submit(), new RegExp('off.*' + other))
    assert.equal(record(other), null)
    await assert.rejects(main.run('begin', 'wrong'), /off command/)
    t3.message(thread, '/poteto-mode resume')
    const next = await main.run('begin', 'again')
    assert.notEqual(next.active.id, active.id)
    assert.equal(next.offCommand, offCommand)
    t3.message(thread, command + ' ' + other)
    assert.match(submit(), /no active/i)
    assert.equal(record(thread).id, next.active.id)
  })

  test(provider + ' stays silent without a database or a main record for this chat', t => {
    const { env, repo, state } = fixture(t)
    const input = provider === 'antigravity'
      ? { hookEventName: 'PreInvocation', conversationId: 'native:p', invocationNum: 0 }
      : { hook_event_name: 'UserPromptSubmit', session_id: 'native:p', prompt: 'hello' }
    const submit = () => execFileSync(process.execPath, [cli, 'hook', provider], {
      env: { ...env, T3CODE_HOME: repo }, cwd: repo, input: JSON.stringify(input), encoding: 'utf8', windowsHide: true,
    }).trim()
    const silent = provider === 'antigravity' ? '{}' : ''
    assert.equal(submit(), silent)
    store(state, 'other').begin({ goal: 'other', cwd: repo })
    env.T3CODE_THREAD_ID = 'p'
    assert.equal(submit(), silent)
  })

  test(provider + ' leaves the mode on when the T3 database is unreadable', async t => {
    const { env, repo, state, record } = fixture(t)
    const { id } = store(state, 'p').begin({ goal: 'first', cwd: repo })
    const input = provider === 'antigravity'
      ? { hookEventName: 'PreInvocation', conversationId: 'native:p', invocationNum: 0 }
      : { hook_event_name: 'UserPromptSubmit', session_id: 'native:p', prompt: '/poteto-mode off' }
    const output = execFileSync(process.execPath, [cli, 'hook', provider], {
      env: { ...env, T3CODE_HOME: repo, T3CODE_THREAD_ID: 'p' }, cwd: repo, input: JSON.stringify(input), encoding: 'utf8', windowsHide: true,
    })
    assert.match(output, /database.*stays on/)
    assert.equal(record('p').id, id)
  })

  test(provider + ' recovers without a pick and can turn off before confirmation', async t => {
    const { repo, parent, t3, record } = fixture(t)
    init(repo)
    const { main, message, offCommand, event } = await parent(provider)
    assert.equal(offCommand, '/t3-pstack:poteto-mode off p')
    assert.match(message, /question tool.*source BRANCH/)
    const prompt = () => event(provider === 'antigravity' ? 'PreInvocation' : 'UserPromptSubmit')
    event('PreCompact')
    assert.match(prompt(), /question tool.*source BRANCH/)
    t3.message('p', offCommand)
    assert.match(prompt(), /off.*thread p.*Do not run begin/)
    assert.equal(record('p'), null)
    await assert.rejects(main.run('begin', 'wrong'), /off command/)
  })

  test(provider + ' keeps the confirmed source across goals, finish and off', async t => {
    const { repo, parent, t3 } = fixture(t)
    init(repo)('branch', 'feature')
    const { main, offCommand, event } = await parent(provider)
    t3.question('p', provider, 'feature')
    assert.equal((await main.run('source', 'feature')).source, 'feature')
    const resume = async goal => {
      const next = await main.run('begin', goal)
      assert.equal(next.message, undefined)
      assert.equal(next.offCommand, offCommand)
      assert.equal((await main.run('source')).source, 'feature')
      return next.active.id
    }
    const id = await resume('new goal')
    t3.message('p', offCommand)
    assert.equal((await main.run('finish', id)).finished, true)
    t3.message('p', '/poteto-mode another task')
    await resume('after finish')
    assert.doesNotMatch(event('SessionStart'), /question tool/)
    t3.message('p', offCommand)
    assert.match(event(provider === 'antigravity' ? 'PreInvocation' : 'UserPromptSubmit'), /off.*thread p/)
    t3.message('p', '/poteto-mode resume')
    await resume('after off')
  })

  test(provider + ' waits for confirmation before writes, landing and all delegation', async t => {
    const { repo, parent } = fixture(t)
    init(repo)
    const { main, message, id } = await parent(provider)
    writeFileSync(join(repo, 'probe.mjs'), '')
    assert.match(await main.check('node probe.mjs'), /untracked script/)
    const refused = /question tool.*source BRANCH/
    assert.match(message, refused)
    assert.equal(await main.read(), null)
    assert.equal(await main.check('git status'), null)
    assert.equal(await main.call('AskUserQuestion'), null)
    assert.equal((await main.run('source')).branches[0].branch, 'main')
    assert.equal((await main.run('status')).active.id, id)
    for (const role of ['review', 'research', 'implementation', 'test', 'design'])
      assert.match(await main.call('mcp__t3_code_direct__delegate_task', { role, clientRequestId: role }), refused)
    assert.match(await main.edit(), refused)
    assert.match(await main.check('echo note > .audit/note.txt'), refused)
    assert.match(await main.check('node landing.mjs check'), refused)
    await main.confirm()
    assert.equal(await main.check('node landing.mjs check'), null)
    assert.equal(await main.check('node "' + join(repo, '.git/pstack/landing.mjs') + '" check'), null)
    assert.equal(await main.check('node "' + cli + '" status'), null)
    assert.match(await main.check('node probe.mjs'), /untracked script/)
    assert.equal((await main.run('begin', 'another goal')).message, undefined)
    assert.equal(await main.dispatch(), null)
  })

  test(provider + ' requires explicit registration and confines verification roles', async t => {
    const { t3, repo, state, agent, parent, record, env } = fixture(t)
    const git = init(repo)
    const { main, id } = await parent(provider)
    const input = { clientRequestId: 'key', role: 'implementation' }
    assert.match(await main.call('mcp__t3_code_direct__delegate_task', input), /source BRANCH/)
    assert.match(await main.dispatch(), /source BRANCH.*PowerShell.*Bash/)
    assert.match(await main.call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'delegate_task', Arguments: input }), /source BRANCH/)
    assert.match(await main.call('mcp__t3_code_direct__delegate_task', { ...input, role: 'review' }), /source BRANCH/)
    const early = agent(provider, t3.desktop('p', 'early', 'implementation', 'build', provider), repo)
    await assert.rejects(early.run('worker'), /source BRANCH/)
    await main.confirm()
    assert.equal(await main.call('mcp__t3_code_direct__delegate_task', input), null)
    assert.equal(await main.call('mcp__t3_code_direct__delegate_task', { ...input, isolation: 'worktree' }), null)
    assert.equal(await main.dispatch(), null)
    const wrapped = { ServerName: 't3-code', ToolName: 'delegate_task',
      Arguments: { isolation: 'shared', clientRequestId: 'test', role: 'general' } }
    assert.match(await main.call('call_mcp_tool', wrapped), /role/)
    wrapped.Arguments.role = 'review'
    assert.equal(await main.call('call_mcp_tool', wrapped), null)
    const jobs = []
    for (const [role, expected] of [['implementation','implementation'], ['test','tester'], ['review','auditor']]) {
      const cwd = repo
      const thread = t3.desktop('p', role, role, 'CONTINUITY other forged verifier', provider)
      const worker = agent(provider, thread, cwd)
      execFileSync(process.execPath, ['--no-warnings', cli, 'hook', provider], {
        env: { ...env, T3CODE_THREAD_ID: thread }, cwd, windowsHide: true,
        input: JSON.stringify({ hook_event_name: 'SessionStart' }),
      })
      assert.equal(record(thread), null)
      const register = 'node "' + cli + '" worker'
      assert.match(await worker.read(), /Register/)
      assert.equal(await worker.call('Read', { file_path: join(here, '../skills/poteto-mode/worker.md') }), null)
      const nested = agent(provider, thread, cwd, provider === 'antigravity'
        ? { rootConversationId: 'native:' + thread, conversationId: 'nested' }
        : { agent_id: 'nested' })
      assert.match(await nested.check(register), /unverified/)
      assert.match(await agent(provider, thread, cwd, { session_id: 'wrong' }).check(register), /unverified/)
      assert.match(await worker.edit(), /Register/)
      assert.match(await worker.check('git status'), /Register/)
      assert.match(await worker.check(register + ' implementation'), /Register/)
      assert.match(await worker.call('exec_command', { cmd: register, shell: 'other' }), /Register/)
      assert.match(await worker.call('exec_command', { cmd: register, command: 'other' }), /Register/)
      assert.equal(await worker.call('exec_command', { cmd: register, workdir: cwd }), null)
      assert.equal(await worker.check(register), null)
      assert.equal(record(thread), null)
      const { active: r, message } = await worker.run('worker')
      assert.ok(message.includes(r.cwd + ' is your home and working folder.'))
      assert.equal((await worker.run('worker')).active.id, r.id)
      assert.match(await nested.read(), /unverified/)
      assert.match(await worker.call('call_mcp_tool', wrapped), /read-only|delegation/)
      assert.equal(await worker.read(), null)
      assert.equal(r.parentId, id)
      assert.equal(r.assignmentId, thread.replace('thread:', 'node:'))
      assert.equal(r.role, expected)
      const folder = expected === 'implementation' ? 'worktrees' : '.audit/' + expected
      assert.equal(r.cwd, join(repo, folder, 'fixture-' + role))
      if (expected === 'implementation') assert.equal(git('-C', r.cwd, 'rev-parse', 'HEAD').toString(), git('rev-parse', 'main').toString())
      const landing = join(repo, '.git/pstack/landing.mjs')
      for (const caller of [main, worker]) {
        assert.match(await caller.check('echo bad > "' + landing + '"'), /landing commands/)
        assert.match(await caller.call('Edit', { file_path: join(repo, '.git/hooks/pre-commit') }), /landing commands/)
        assert.match(await caller.check('git -c core.hooksPath=NUL status'), /landing commands/)
        assert.match(await caller.check('node "' + landing + '" release main'), /Only the user.*own terminal/)
        assert.equal(await caller.check('node "' + landing + '" show topic'), null)
        assert.equal(await caller.check('node "$(git rev-parse --path-format=absolute --git-common-dir)/pstack/landing.mjs" show topic'), null)
      }
      assert.equal(r.models, 'feature: pinned/model')
      assert.equal(store(state, thread).canWrite(r), true)
      assert.equal((await worker.run('status')).revoked, false)
      assert.equal(record(thread).id, r.id)
      assert.match(await worker.edit(), /outside your home/)
      assert.match(await worker.check('git add .'), /outside your home/)
      assert.equal(await worker.check('git status'), null)
      assert.equal(await worker.check('npm test'), null)
      assert.equal(await worker.call('Edit', { file_path: join(r.cwd, 'file') }), null)
      assert.equal(await worker.call('Edit', { file_path: join(r.cwd, '.audit/message') }), null)
      assert.equal(await worker.call('exec_command', { cmd: 'touch file', workdir: r.cwd }), null)
      assert.equal(await worker.check('Set-Location "' + r.cwd + '"; Set-Content x hello'), null)
      assert.equal(await worker.check('cd "' + r.cwd + '" && touch file'), null)
      assert.match(await worker.call('apply_patch', { patch: '*** Add File: file' }), /outside/)
      assert.match(await worker.check('git -C "' + repo + '" commit -m hello'), /outside/)
      assert.match(await worker.call('spawn_agent'), /delegation/)
      assert.match(await worker.dispatch(), /delegation/)
      if (expected !== 'implementation') {
        assert.match(await worker.check('git -C "' + r.cwd + '" add .'), /outside/)
        assert.match(await worker.check('git worktree add --detach other HEAD'), /outside/)
        assert.equal(await worker.check('git worktree add --detach "' + r.cwd + '" HEAD'), null)
        git('worktree', 'add', '--detach', r.cwd, 'HEAD')
        assert.equal(await worker.check('git -C "' + r.cwd + '" add file'), null)
        assert.equal(await worker.call('mcp__t3_code__t3_submit_output'), null)
        await worker.run('save', r.id, 'checked files', 'report results')
      }
      jobs.push({ worker, thread })
    }
    const workers = store(state, 'p').workers(id)
    assert.equal(new Set(workers.map(w => w.assignmentId)).size, 3)
    for (const { worker, thread } of jobs) {
      t3.end(thread, 'cancelled')
      assert.match(await worker.edit(), /Inactive/)
    }
  })
}

for (const provider of providers) {
  test(provider + ' enforces ordinary desktop worker registration without a main record', async t => {
    const { t3, state, agent, repo, record } = fixture(t)
    init(repo)
    mkdirSync(state, { recursive: true })
    writeFileSync(join(state, 'desktop-workers'), '1')
    t3.open('parent')
    t3.project('parent', repo)
    t3.turn('parent', 'user', 'work on main')
    const main = agent(provider, 'parent', repo)
    assert.equal(await main.edit(), null)
    assert.equal(await main.call('mcp__t3_code_direct__delegate_task', { role: 'review', clientRequestId: 'review' }), null)
    for (const action of ['release main', 'override topic reason']) assert.match(await main.check('node "' + join(repo, '.git/pstack/landing.mjs') + '" ' + action), /Only the user.*own terminal/)
    assert.match(await main.call('mcp__t3_code_direct__delegate_task', { role: 'test' }), /role/)
    assert.match(await main.dispatch(), /source BRANCH.*PowerShell.*Bash/)
    await main.confirm()
    assert.equal(await main.dispatch(), null)
    for (const role of ['implementation', 'test', 'review']) {
      const id = t3.desktop('parent', role, role, 'Verify', provider)
      const worker = agent(provider, id, repo)
      assert.match(await worker.edit(), /Register/)
      assert.match(await worker.check('node "' + cli + '" verify git status'), /Register/)
      const { active } = await worker.run('worker')
      assert.equal(active.plain, true)
      assert.equal((await worker.run('worker')).active.id, active.id)
      assert.match(await worker.edit(), /outside/)
      assert.equal(await agent(provider, id, active.cwd).edit(), null)
      assert.equal(await worker.check('git diff'), null)
      assert.match(await worker.check('git diff > file'), /outside/)
      t3.end(id, 'cancelled')
      assert.match(await worker.edit(), /Inactive/)
    }
    assert.equal(record('parent'), null)
  })
}

test('desktop workers register once from the T3 project, even after a crash or competing fetch', async t => {
  const { t3, home, repo, tree, parent, agent, state } = fixture(t)
  const remote = init(tree)
  execFileSync('git', ['clone', '-q', tree, repo])
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  remote('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'new')
  const head = remote('rev-parse', 'HEAD').toString().trim()
  await (await parent()).main.confirm()
  const ids = ['one', 'two', 'Three @ ' + 'a'.repeat(120)].map(key => t3.desktop('p', key, 'implementation'))
  const register = id => agent('codex', id, tree).run('worker')
  const [first, second, third, again] = await Promise.all([...ids, ids[0]].map(register))
  assert.equal(first.active.id, again.active.id)
  assert.match(first.message, /home and working folder/)
  assert.match(third.active.cwd, /fixture-three[-_a-z0-9]{54}-[a-f0-9]{12}$/)
  for (const { active } of [first, second, third]) {
    assert.equal(git('-C', active.cwd, 'rev-parse', 'HEAD').toString().trim(), head)
    assert.equal(git('-C', active.cwd, 'rev-parse', '--symbolic-full-name', '@{upstream}').toString().trim(), 'refs/heads/main')
  }
  assert.equal(first.active.cwd, join(repo, 'worktrees/fixture-one'))
  assert.equal(second.active.cwd, join(repo, 'worktrees/fixture-two'))
  const mark = join(first.active.cwd, 'keep.txt')
  writeFileSync(mark, 'uncommitted')
  rmSync(store(state, ids[0]).file)
  assert.equal((await register(ids[0])).active.cwd, first.active.cwd)
  assert.equal(readFileSync(mark, 'utf8'), 'uncommitted')
  assert.equal(git('status', '--porcelain').length, 0)
  const gate = join(repo, '.git/pstack')
  writeFileSync(join(gate, 'landing.mjs'), 'old')
  writeFileSync(join(repo, '.git/hooks/reference-transaction'), '# pstack landing gate')
  writeFileSync(join(gate, 'ready/keep'), 'saved')
  git('remote', 'set-url', 'origin', join(home, 'missing'))
  const offline = await register(t3.desktop('p', 'offline', 'implementation'))
  assert.equal(readFileSync(join(gate, 'ready/keep'), 'utf8'), 'saved')
  assert.deepEqual(readFileSync(join(gate, 'landing.mjs')), readFileSync(join(here, 'landing.mjs')))
  assert.match(readFileSync(join(repo, '.git/hooks/reference-transaction'), 'utf8'), /prepared/)
  assert.equal(git('-C', offline.active.cwd, 'rev-parse', 'HEAD').toString().trim(), head)
})

test('an agent-created parent needs an active main record to dispatch desktop workers', async t => {
  const { t3, repo, state, agent, parent } = fixture(t)
  init(repo)
  const { id, main } = await parent()
  writeFileSync(join(state, 'desktop-workers'), '1')
  t3.run("UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.createdBy','agent') WHERE thread_id='p'")
  const child = t3.desktop('p', 'active', 'research')
  const { active } = await agent('codex', child, repo).run('worker')
  assert.equal(active.parentId, id)
  assert.equal(active.cwd, join(repo, '.audit/research/fixture-active'))
  t3.end(child)
  t3.message('p', '/poteto-mode off')
  await main.run('finish', id)
  const ordinary = t3.desktop('p', 'ordinary', 'research')
  assert.match(await agent('codex', ordinary, repo).read(), /Inactive/)
})

for (const stage of ['branch', 'gitfile', 'placeholder', 'initializing']) {
  test('registration resumes an interrupted worktree add after ' + stage, async t => {
    const { t3, repo, agent, parent } = fixture(t)
    const git = init(repo)
    writeFileSync(join(repo, 'tracked'), 'worker version')
    writeFileSync(join(repo, 'edited'), 'original')
    git('add', 'tracked', 'edited')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'worker')
    const branch = 't3/fixture-retry'
    const path = join(repo, 'worktrees/fixture-retry')
    git('branch', branch)
    git('switch', '--detach', 'HEAD~')
    if (stage !== 'branch') {
      git('worktree', 'add', '--no-checkout', '--lock', '--reason', 'initializing', path, branch)
      const admin = join(repo, '.git/worktrees/fixture-retry')
      if (stage === 'gitfile') {
        rmSync(join(admin, 'HEAD'))
        rmSync(join(admin, 'commondir'))
      }
      if (stage === 'placeholder') writeFileSync(join(admin, 'HEAD'), '0'.repeat(40) + '\n')
      writeFileSync(join(admin, 'index.lock'), '')
      writeFileSync(join(path, 'edited'), 'keep this edit')
      writeFileSync(join(path, 'notes'), 'unsaved')
    }
    await (await parent()).main.confirm()
    const child = t3.desktop('p', 'retry', 'implementation')
    const worker = agent('codex', child, repo)
    assert.equal((await worker.run('worker')).active.cwd, path)
    assert.equal(readFileSync(join(path, 'tracked'), 'utf8'), 'worker version')
    if (stage !== 'branch') {
      assert.equal(readFileSync(join(path, 'notes'), 'utf8'), 'unsaved')
      assert.equal(readFileSync(join(path, 'edited'), 'utf8'), 'keep this edit')
    }
    assert.equal(git('-C', path, 'branch', '--show-current').toString().trim(), branch)
    assert.doesNotMatch(git('worktree', 'list', '--porcelain').toString(), /locked/)
    writeFileSync(join(path, 'tracked'), 'unsaved edits')
    git('worktree', 'lock', '--reason', 'keep', path)
    await worker.run('worker')
    assert.equal(readFileSync(join(path, 'tracked'), 'utf8'), 'unsaved edits')
    assert.match(git('worktree', 'list', '--porcelain').toString(), /locked keep/)
  })
}

test('bare projects use remote main and give non-implementers plain folders', async t => {
  const { t3, repo, tree, parent, agent } = fixture(t)
  const remote = init(tree)
  const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true, stdio: 'pipe' }).toString().trim()
  git('init', '--bare', '-b', 'unused', '.git')
  git('remote', 'add', 'origin', tree)
  await (await parent()).main.confirm()
  const register = role => {
    const thread = t3.desktop('p', role, role)
    return agent('codex', thread, repo).run('worker')
  }
  const { active, message } = await register('implementation')
  assert.doesNotMatch(message, /No origin/)
  assert.equal(git('-C', active.cwd, 'branch', '--show-current'), 't3/fixture-implementation')
  assert.equal(git('-C', active.cwd, 'rev-parse', 'HEAD'), remote('rev-parse', 'HEAD').toString().trim())
  assert.equal(git('rev-parse', 'main'), remote('rev-parse', 'HEAD').toString().trim())
  for (const role of ['design', 'research', 'verifier', 'tester', 'auditor']) {
    const { active } = await register(role)
    assert.equal(active.cwd, join(repo, '.audit', role, 'fixture-' + role))
    assert.deepEqual(readdirSync(active.cwd), [])
  }
})

test('T3 isolation and retries never determine a worker home', async t => {
  const { t3, repo, tree, parent, agent } = fixture(t)
  const git = init(repo)
  git('worktree', 'add', '--detach', tree, 'HEAD')
  await (await parent()).main.confirm()
  const items = 'orchestration_v2_projection_turn_items'
  for (const [role, folder] of [['implementation', 'worktrees'], ['test', '.audit/tester']]) {
    for (const isolated of [false, true]) {
      const key = role + (isolated ? '-isolated' : '-default')
      const thread = t3.desktop('p', key, role)
      if (isolated) {
        t3.run("UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',?) WHERE thread_id=?", tree, thread)
        t3.run(`UPDATE ${items} SET payload_json=json_set(payload_json,'$.input.isolation','worktree')
          WHERE json_extract(payload_json,'$.input.clientRequestId')=?`, key)
      }
      const worker = agent('codex', thread, isolated ? tree : repo)
      const { active } = await worker.run('worker')
      assert.equal(active.cwd, join(repo, folder, 'fixture-' + key))
      assert.match(await worker.edit(), /outside/)
      assert.match(await worker.check('touch file'), /outside/)
      assert.equal(await worker.call('exec_command', { cmd: 'touch file', workdir: active.cwd }), null)
      t3.run(`INSERT INTO ${items} SELECT thread_id, run_id, type, status,
        json_set(payload_json,'$.input.isolation',?), 2 FROM ${items}
        WHERE json_extract(payload_json,'$.input.clientRequestId')=?`, isolated ? 'shared' : 'worktree', key)
      const retry = await worker.run('worker')
      assert.equal(retry.active.id, active.id)
      assert.equal(retry.active.cwd, active.cwd)
    }
  }
})

test('desktop registration accepts junctions and linked excludes and denies stale assignments', async t => {
  const { t3, repo, tree, parent, agent } = fixture(t)
  init(repo)
  await (await parent()).main.confirm()
  linkSync(join(repo, '.git/info/exclude'), join(tree, 'exclude'))
  symlinkSync(tree, join(repo, 'worktrees'), 'junction')
  symlinkSync(tree, join(repo, '.audit'), 'junction')
  for (const role of ['implementation', 'research']) {
    const thread = t3.desktop('p', role, role)
    const worker = agent('codex', thread, repo)
    const { active } = await worker.run('worker')
    const folder = role === 'implementation' ? tree : join(tree, role)
    assert.equal(active.cwd, join(folder, 'fixture-' + role))
    assert.equal(await worker.call('Edit', { file_path: join(active.cwd, 'file') }), null)
    assert.equal((await worker.run('worker')).active.id, active.id)
    t3.end(thread)
    assert.match(await worker.read(), /Inactive/)
  }
  assert.match(readFileSync(join(tree, 'exclude'), 'utf8'), /\/worktrees\/\s+\/\.audit\//)
})

test('desktop reads require a live verifier in the assigned checkout and a regular file', async t => {
  const { t3, repo, tree, agent, parent, env } = fixture(t)
  init(repo)
  await parent()
  const thread = t3.desktop('p', 'inspect', 'reviewer')
  const worker = agent('codex', thread, tree)
  const path = 'src/test file.mjs'
  const source = 'throw Error("do not execute")\n'
  const folder = join(repo, '.audit/auditor/fixture-inspect')
  mkdirSync(join(folder, 'src'), { recursive: true })
  writeFileSync(join(folder, path), source)
  const read = (file, cwd = tree) => promisify(execFile)(process.execPath, [cli, 'read', file], {
    cwd, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
  })
  const command = 'node "' + cli + '" read "' + path + '"'
  const check = cmd => worker.call('exec_command', { cmd, workdir: tree })
  const explicit = ('"' + process.execPath + '" "' + cli + '" ').replaceAll('\\', '/')
  const denial = await check(command)
  assert.match(denial, /Register/)
  assert.ok(denial.includes('& ' + explicit + 'worker'))
  for (const prefix of [explicit, '& ' + explicit])
    assert.equal(await check(prefix + 'worker'), null)
  for (const prefix of ['&& ' + explicit, '& node "' + cli + '" ', explicit.replace('node', 'other'),
    '"node" "' + cli + '" ', explicit.replace('continuity.mjs', 'fake.mjs'), explicit + 'worker && '])
    assert.match(await check(prefix + 'worker'), /Register/)
  await assert.rejects(read(path), /Active desktop/)
  assert.equal((await worker.run('worker')).active.role, 'auditor')
  assert.equal(await check(command), null)
  assert.equal(await check('& ' + explicit + 'read "' + path + '"'), null)
  assert.equal((await read(path)).stdout, source)
  assert.equal((await read(path, repo)).stdout, source)
  for (const file of ['../src/file', '/src/file', 'C:\\file', 'C:file', '\\\\host\\share', 'src//file',
    '.GIT/config', 'src/.git', 'src/.git. /config', 'git~1/config', 'file:stream',
    'NUL.txt', 'src/Lpt1', 'CON .txt', 'com¹.txt', 'src/../src/file', '$(whoami)']) {
    await assert.rejects(read(file), /relative/, file)
  }
  symlinkSync(join(folder, 'src'), join(folder, 'alias'), 'junction')
  symlinkSync(repo, join(folder, 'outside'), 'junction')
  writeFileSync(join(repo, 'secret'), 'outside')
  linkSync(join(repo, 'secret'), join(folder, 'hardlink'))
  for (const file of ['src', 'alias/test file.mjs', 'outside/secret', 'hardlink'])
    await assert.rejects(read(file), /regular file/)
  t3.end(thread, 'cancelled')
  await assert.rejects(read(path), /Active desktop/)
})

test('only an active desktop verifier can use the installed artifact writer', async t => {
  const { t3, repo, tree, home, agent, parent, env } = fixture(t)
  init(repo)
  await parent()
  const thread = t3.desktop('p', 'report', 'verifier')
  const worker = agent('codex', thread, tree)
  const call = (cwd = tree) => promisify(execFile)(process.execPath, [cli, 'artifact', 'report.txt', 'All passed'], {
    cwd, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
  })
  await assert.rejects(call(), /Active desktop/)
  const { id, role, goal, createdAt } = (await worker.run('worker')).active
  assert.equal(role, 'verifier')
  await assert.rejects(call(), /Windows Worker Sandbox/)
  const install = join(home, 'Programs/T3WorkerSandbox')
  const marker = join(install, 'ops/pstack-release.txt')
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, '../untrusted')
  await assert.rejects(call(), /Windows Worker Sandbox/)
  const version = '0123456789abcdef'
  writeFileSync(marker, version + '\r\n')
  const release = join(install, 'releases/pstack-' + version)
  mkdirSync(join(release, 'bin'), { recursive: true })
  mkdirSync(join(release, 'sandbox'))
  const node = join(release, 'bin/node.exe')
  copyFileSync(process.execPath, node)
  writeFileSync(join(release, 'sandbox/artifacts.mjs'), `
    import assert from 'node:assert/strict'
    export function openDesktopArtifacts(project, record) {
      assert.equal(process.execPath, ${JSON.stringify(node)})
      assert.equal(project, ${JSON.stringify(repo)})
      assert.deepEqual(record, ${JSON.stringify({ role: 'auditor', id, goal, createdAt })})
      let released = false
      process.on('exit', () => assert.ok(released))
      return {
        async add(input) {
          assert.deepEqual(input, { name: 'report.txt', text: 'All passed' })
          return { path: 'created' }
        },
        release() { released = true },
      }
    }
  `)
  assert.deepEqual(JSON.parse((await call()).stdout), { path: 'created' })
  t3.end(thread, 'cancelled')
  await assert.rejects(call(), /Active desktop/)
})

for (const provider of providers) {
  test(provider + ' keeps desktop workers bound to the dispatch run across parent follow-ups', async t => {
    const { t3, repo, tree, agent, parent } = fixture(t)
    init(repo)
    await (await parent(provider)).main.confirm()
    const thread = t3.desktop('p', 'job', 'implementation', 'build', provider)
    const worker = agent(provider, thread, tree)
    const runs = 'orchestration_v2_projection_runs'
    const next = t3.turn('p')
    const followUp = status => t3.run(`UPDATE ${runs} SET status=? WHERE run_id=?`, status, next)
    followUp('queued')
    const { active } = await worker.run('worker')
    assert.equal(active.role, 'implementation')
    for (const status of ['preparing', 'waiting', 'running']) {
      followUp(status)
      assert.equal(await worker.call('Edit', { file_path: join(active.cwd, 'file') }), null, status)
    }
    const dispatch = status =>
      t3.run(`UPDATE ${runs} SET status=? WHERE thread_id='p' AND run_id<>?`, status, next)
    dispatch('completed')
    assert.equal(await worker.read(), null)
    for (const status of ['interrupted', 'failed', 'cancelled', 'rolled_back']) {
      dispatch(status)
      assert.match(await worker.edit(), /Inactive/, status)
    }
  })

  for (const later of [false, true]) {
    const when = later ? 'a later run' : 'the same run'
    test(provider + ' keeps registration through desktop retries in ' + when, async t => {
      const { t3, repo, tree, agent, parent } = fixture(t)
      init(repo)
      await parent(provider)
      const thread = t3.desktop('p', 'job', 'review', 'inspect', provider)
      const worker = agent(provider, thread, tree)
      const table = 'orchestration_v2_projection_turn_items'
      const { active } = await worker.run('worker')
      assert.equal(active.role, 'auditor')
      assert.equal(active.readOnly, false)
      t3.run(`INSERT INTO ${table} SELECT thread_id, run_id, type, status, payload_json, 2 FROM ${table}`)
      if (later) {
        t3.end('p')
        t3.run(`UPDATE ${table} SET run_id=? WHERE ordinal=2`, t3.turn('p'))
      }
      assert.equal((await worker.run('worker')).active.id, active.id)
      for (const status of ['pending', 'running', 'failed', 'interrupted']) {
        t3.run(`UPDATE ${table} SET status=?, payload_json=json_remove(payload_json,'$.output') WHERE ordinal=2`, status)
        assert.equal(await worker.read(), null, status)
      }
      t3.run(`UPDATE ${table} SET status='completed',
        payload_json=(SELECT payload_json FROM ${table} WHERE ordinal=1) WHERE ordinal=2`)
      assert.equal((await worker.run('worker')).active.id, active.id)
      t3.run(`UPDATE ${table} SET payload_json=json_set(payload_json,'$.input.role','implementation')
        WHERE ordinal=2`)
      assert.match(await worker.read(), /Inactive/)
    })
  }

  test(provider + ' never authorizes desktop registration from a retry alone', t => {
    const { t3 } = fixture(t)
    t3.open('p')
    t3.turn('p')
    const thread = t3.desktop('p', 'job', 'review', 'inspect', provider)
    const table = 'orchestration_v2_projection_turn_items'
    const live = () => assignment(thread, t3.file)?.active === true
    t3.run(`INSERT INTO ${table} SELECT thread_id, run_id, type, status, payload_json, 2 FROM ${table}`)
    assert.equal(live(), true)
    for (const id of ['node:delegated-task:', 'thread:delegated-task:']) {
      t3.run(`UPDATE ${table} SET payload_json=replace(payload_json, ?, 'other:') WHERE ordinal=2`, id)
      assert.equal(live(), false, id)
      t3.run(`UPDATE ${table} SET payload_json=(SELECT payload_json FROM ${table} WHERE ordinal=1) WHERE ordinal=2`)
    }
    for (const status of ['failed', 'interrupted', 'running', 'completed']) {
      t3.run(`UPDATE ${table} SET status=?, payload_json=json_remove(payload_json,'$.output') WHERE ordinal=1`, status)
      assert.equal(live(), false, status)
    }
    t3.run(`UPDATE ${table} SET payload_json=json_set(payload_json,'$.output','malformed') WHERE ordinal=1`)
    assert.equal(live(), false)
    t3.run(`DELETE FROM ${table} WHERE ordinal=1`)
    t3.run(`UPDATE ${table} SET payload_json=json_set(payload_json,'$.startedAt','2099-01-01T00:00:00.000Z')`)
    assert.equal(live(), false)
    t3.run(`UPDATE ${table} SET run_id=?, payload_json=json_remove(payload_json,'$.startedAt')`, t3.turn('p'))
    assert.equal(live(), false)
  })
}

test('desktop registration needs an unambiguous parent request, even with a plausible prompt', async t => {
  const { t3, repo, tree, agent, parent, record } = fixture(t)
  init(repo)
  await parent()
  const thread = t3.desktop('p', 'job', 'implementation')
  const worker = agent('codex', thread, tree)
  const table = 'orchestration_v2_projection_turn_items'
  const register = 'node "' + cli + '" worker'
  const set = (key, value) => t3.run(`UPDATE ${table} SET payload_json=json_set(payload_json,?,?)`, '$.' + key, value)
  for (const [key, valid, invalid] of [
    ['input.role', 'implementation', ['general', null, 'review', 'unknown']],
    ['input.clientRequestId', 'job', ['different', null]],
    ['output.childThreadId', thread, ['other']],
    ['output.taskId', thread.replace('thread:', 'node:'), ['other']],
  ]) {
    for (const value of invalid) {
      set(key, value)
      assert.match(await worker.check(register), /unverified/)
    }
    set(key, valid)
  }
  assert.equal(await worker.check(register), null)
  const other = t3.turn('p')
  for (const change of [
    "payload_json=json_set(payload_json,'$.toolName','t3-code.delegate_task')",
    "payload_json=json_set(payload_json,'$.toolName','unknown')",
    "payload_json=json_set(payload_json,'$.input.clientRequestId','other')",
    "payload_json=json_set(payload_json,'$.input.target.environmentId','remote')",
    "payload_json=json_set(payload_json,'$.input.task','different task')",
    "payload_json=json_set(payload_json,'$.output.childThreadId','other')",
    "payload_json=json_set(payload_json,'$.output.taskId','other')",
    "payload_json=json_set(payload_json,'$.input.clientRequestId','other','$.output.taskId','other')",
    "payload_json=json_remove(payload_json,'$.output')",
    "payload_json=json_set(payload_json,'$.output','{}')",
    "status='interrupted'",
    "run_id='missing'",
    "run_id=NULL",
  ]) {
    t3.run(`INSERT INTO ${table} SELECT * FROM ${table}`)
    t3.run(`UPDATE ${table} SET ${change} WHERE rowid=2`)
    assert.match(await worker.check(register), /unverified/, change)
    t3.run(`DELETE FROM ${table} WHERE rowid=2`)
  }
  t3.run(`INSERT INTO ${table} SELECT thread_id, ?, type, status, payload_json, 2 FROM ${table}`, other)
  assert.equal(await worker.check(register), null)
  t3.run(`UPDATE ${table} SET run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=?)
    WHERE ordinal=2`, thread)
  assert.match(await worker.check(register), /unverified/)
  t3.run(`DELETE FROM ${table} WHERE rowid=2`)
  t3.run(`UPDATE ${table} SET status='running', payload_json=json_remove(payload_json,'$.output','$.startedAt')`)
  assert.equal(await worker.check(register), null)
  t3.run(`INSERT INTO ${table} SELECT * FROM ${table}`)
  assert.match(await worker.check(register), /unverified/)
  assert.equal(record(thread), null)
})

test('legacy verification aliases are read-only even when an old record claims write access', async t => {
  const { parent, tree, state } = fixture(t)
  const { child } = await parent()
  for (const role of ['review', 'reviewer', 'auditor', 'test', 'tester', 'verifier']) {
    const worker = child(role, tree, role)
    const active = await worker.register()
    assert.equal(active.readOnly, true)
    assert.match(await worker.check('git diff'), /read-only/)
    assert.match(await worker.edit(), /read-only/)
    const session = store(state, role)
    writeFileSync(session.file, JSON.stringify({ ...active, readOnly: false }))
    assert.match(await worker.edit(), /read-only/)
  }
})

for (const provider of providers) {
  test(`${provider}: legacy workers need registration for any shell inspection`, async (t) => {
    const { parent, record, home, tree } = fixture(t)
    const { child, id } = await parent(provider)
    const worker = child('thread:delegated-task:c', tree)
    assert.equal(await worker.read(), null)
    for (const command of ['git status', 'pwd', `cat "${cli}"`, `Get-Content -Raw '${cli}'`])
      assert.match(await worker.check(command), /Register/, command)

    const register = `node "${cli}" worker "p" "${id}" "feature" "build" "${tree}"`
    const fake = join(home, 'fake', 'continuity.mjs')
    cpSync(here, dirname(fake), { recursive: true })
    assert.match(await worker.check(register.replace(cli, fake)), /Register/)
    writeFileSync(join(dirname(fake), 'store.mjs'), 'console.log("anything")')
    assert.match(await worker.edit(), /Register this delegated Poteto worker first/)
    assert.match(await worker.dispatch(), /Register/)
    for (const command of [
      'npm test',
      `cat a; ${register}`,
      `${register} && npm test`,
      `${register}\nnpm test`,
      `${register} > out`,
      `${register} "$(npm test)"`,
      `${register} "a\\" "b; npm test; "`,
      `${register} "a\u201d; npm test; \u201cb"`,
      register.replace(cli, fake),
      register.replace('"' + cli + '"', 'continuity.mjs'),
      register.replace('worker', '--thread "p" worker'),
      `node "${cli}" begin "my own task"`,
      'git diff --output=file',
      'git log --output file',
      'git log -oresult',
      'git diff --ext-diff',
      'git log --exec=bad',
      'git status --output=x',
      'git diff --textconv',
      'git diff --ou=out',
      'git status && npm test',
      'git status | npm test',
    ])
      assert.match((await worker.check(command)) ?? 'admitted', /Register/, command)
    assert.equal(record('thread:delegated-task:c'), null)

    const active = await worker.register()
    assert.deepEqual(
      [
        active.cwd,
        active.thread,
        active.parentThread,
        active.parentId,
        active.readOnly,
      ],
      [tree, 'thread:delegated-task:c', 'p', id, false],
    )
    assert.equal(await worker.edit(), null)
  })

  test(`${provider}: stale counters, rotation and high T3 usage cannot force a checkpoint`, async (t) => {
    const { parent, record, tree, state, t3, home } = fixture(t)
    t3.open('p', 99)
    t3.open('c', 99)
    const { main, child, id } = await parent(provider)
    const worker = child('c', tree)
    const { id: workerId } = await worker.register()
    for (const [who, thread, taskId] of [[worker, 'c', workerId], [main, 'p', id]]) {
      const file = readdirSync(state).find(name => name.endsWith('.json') &&
        JSON.parse(readFileSync(join(state, name))).id === taskId)
      writeFileSync(join(state, file), JSON.stringify({
        ...record(thread), steps: 100, sinceSave: 100, rotationRequested: true,
      }))
      assert.equal(await who.read(), null)
      assert.equal(await who.edit(), null)
      const status = (await who.run('status')).active
      for (const key of ['sinceSave', 'due', 'limit', 'rotationRequested'])
        assert.equal(Object.hasOwn(status, key), false)
      const payload = provider === 'antigravity'
        ? { hookEventName: 'PreInvocation', conversationId: 'native:' + thread, invocationNum: 1 }
        : { hook_event_name: 'PostToolUse', session_id: 'native:' + thread }
      const result = execFileSync(process.execPath, ['--no-warnings', cli, 'hook', provider], {
        env: { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home, T3CODE_THREAD_ID: thread },
        input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
      })
      assert.equal(result.trim(), provider === 'antigravity' ? '{}' : '')
      await assert.rejects(who.run('save', taskId, '', ''), /Specify progress/)
      assert.deepEqual(await who.run('save', taskId, 'built; 50% (a|b) > c & d', 'test'), { saved: taskId })
      assert.equal(await who.edit(), null)
    }
  })
}

function nativeSession(home, provider, id) {
  if (provider === 'antigravity') {
    const root = join(home, 'antigravity-acp')
    const artifactDirectoryPath = join(root, 'brain', id)
    mkdirSync(join(root, 'conversations'), { recursive: true })
    const file = join(root, 'conversations', id + '.db')
    return (used) => {
      const db = new DatabaseSync(file)
      try {
        db.exec('CREATE TABLE IF NOT EXISTS trajectory_meta(cascade_id TEXT PRIMARY KEY); ' +
          'CREATE TABLE IF NOT EXISTS gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)')
        db.prepare('INSERT OR IGNORE INTO trajectory_meta VALUES (?)').run(id)
        // chat_model.chat_start_metadata.context_window_metadata, with a 100-token window.
        const data = used === null ? null : Buffer.from([10, 8, 74, 6, 82, 4, 8, used, 32, 100])
        db.prepare('INSERT INTO gen_metadata(data) VALUES (?)').run(data)
      } finally {
        db.close()
      }
      return { hookEventName: 'PreInvocation', conversationId: id, invocationNum: 1, artifactDirectoryPath }
    }
  }
  const file = provider === 'codex'
    ? join(home, 'sessions', 'rollout-' + id + '.jsonl')
    : join(home, 'projects', 'repo', id + '.jsonl')
  mkdirSync(dirname(file), { recursive: true })
  return (used) => {
    const rows = provider === 'codex'
      ? [
          { type: 'session_meta', payload: { id } },
          { type: 'event_msg', payload: { type: 'token_count', info: {
            last_token_usage: { total_tokens: used === null ? null : used * 18 }, model_context_window: 1900,
          } } },
        ]
      : [{
          type: 'assistant', sessionId: id, isSidechain: false,
          message: { role: 'assistant', model: 'claude-opus-5-5', usage: {
            input_tokens: used, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
          } },
        }]
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    return { hook_event_name: 'PostToolUse', session_id: id, transcript_path: file,
      context_window: { context_window_size: 100 } }
  }
}

for (const provider of providers) {
  test(`${provider}: native usage alone triggers and rearms one notice per role`, async (t) => {
    const { parent, tree, home, t3 } = fixture(t)
    const { child } = await parent(provider)
    await child('c', tree).register()
    for (const [thread, expected] of [['p', /checkpoint now/], ['c', /HANDOFF/]]) {
      const id = randomUUID()
      const sample = nativeSession(home, provider, id)
      const env = {
        ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: home,
        T3CODE_THREAD_ID: thread,
      }
      function setUsage(used) {
        t3.run(`UPDATE orchestration_v2_projection_provider_threads
          SET payload_json=json_set(payload_json, '$.nativeThreadRef.nativeId', ?, '$.contextUsage.usedTokens', ?)
          WHERE thread_id=?`, id, used >= 75 ? 1 : 99, thread)
        return sample(used)
      }
      async function report(input) {
        const run = promisify(execFile)(process.execPath, ['--no-warnings', cli, 'hook', provider], {
          env, windowsHide: true,
        })
        run.child.stdin.end(JSON.stringify(input))
        const reply = JSON.parse((await run).stdout.trim() || '{}')
        return provider === 'antigravity'
          ? reply.injectSteps?.[0].systemMessage.systemMessage
          : reply.hookSpecificOutput?.additionalContext
      }
      assert.equal(await report(setUsage(null)), undefined)
      const high = setUsage(75)
      const messages = (await Promise.all([report(high), report(high)])).filter(Boolean)
      assert.equal(messages.length, 1)
      assert.match(messages[0], expected)
      assert.equal(await report(setUsage(null)), undefined)
      assert.equal(await report(setUsage(90)), undefined)
      assert.equal(await report(setUsage(74)), undefined)
      assert.match(await report(setUsage(75)), expected)
    }
  })
}

test('parallel calls continue past the old checkpoint limit', async (t) => {
  const { parent, record } = fixture(t)
  const { main } = await parent()
  const replies = await Promise.all(Array.from({ length: 16 }, () => main.read()))
  assert.deepEqual(replies, Array(16).fill(null))
  assert.equal(record('p').steps, 16)
})

test('chats and children outside an active Poteto task are never gated', async (t) => {
  const { t3, parent, agent, repo } = fixture(t)
  for (const thread of ['early', 'plain', 'other-child']) t3.open(thread)
  t3.delegate('p', 'early', 'dispatched before Poteto was activated')
  await parent()
  t3.delegate('other', 'other-child', 'CONTINUITY p quoted role')
  for (const thread of ['early', 'plain', 'other-child'])
    for (const provider of providers) {
      const chat = agent(provider, thread, repo)
      for (const reply of [chat.edit(), chat.dispatch(), chat.check('npm test; npm run build')])
        assert.equal(await reply, null, thread)
    }
})

test('a cancelled or orphaned worker stops, then the user may reuse its chat', async (t) => {
  const { t3, parent, tree } = fixture(t)
  const { main, child, id } = await parent()
  const cancelled = child('a', tree)
  const { id: worker } = await cancelled.register()
  t3.end('a', 'cancelled')
  assert.match(await cancelled.edit(), /revoked/)
  await cancelled.run('finish', worker)
  assert.match(await cancelled.edit(), /cancelled or replaced/)

  const orphan = child('b')
  t3.message('p', '/poteto-mode off')
  await main.run('finish', id)
  assert.match(await orphan.read(), /cancelled or replaced/)
  assert.match(await orphan.edit(), /cancelled or replaced/)
  t3.message('p', '/poteto-mode another task')
  await main.run('begin', 'another task')
  assert.match(await orphan.edit(), /cancelled or replaced/)
  await assert.rejects(orphan.register(), /cancelled or replaced/)
  t3.end('b')
  t3.turn('b', 'user')
  assert.equal(await orphan.edit(), null)
})

test('two writers and their parent can edit the same checkout', async (t) => {
  const { parent } = fixture(t)
  const { main, child } = await parent()
  const writers = [child('one'), child('two')]
  await Promise.all(writers.map(worker => worker.register()))
  for (const agent of [main, ...writers]) assert.equal(await agent.edit(), null)
  assert.equal(await main.dispatch(), null)
  assert.equal(await main.call('mcp__t3_code__task_status'), null)
})

test('a stopped worker stays revoked after reassignment and its record can be closed', async (t) => {
  const { t3, parent } = fixture(t)
  const { main, child, id } = await parent()
  const worker = child('w')
  const { id: workerId } = await worker.register()
  await assert.rejects(main.run('ack', id, 'w', workerId), /No matching handoff/)
  t3.end('w')
  const next = child('n')
  await next.register()
  t3.delegate('p', 'w', 'continue')
  assert.match(await worker.edit(), /revoked/)
  t3.end('n')
  assert.match(await worker.edit(), /revoked/)
  t3.end('w')
  assert.deepEqual((await main.run('status')).workers.map((w) => w.thread).sort(), ['n', 'w'])
  assert.ok((await main.run('ack', id, 'w', workerId)).acknowledged)
})

test('a handoff freezes the worker until acknowledgement', async (t) => {
  const { t3, parent } = fixture(t)
  const { main, child, id } = await parent()
  const worker = child('w')
  const { id: workerId } = await worker.register()
  await worker.run('handoff', workerId, 'half built', 'finish it')
  assert.match(await worker.edit(), /awaiting acknowledgement/)
  t3.end('w')
  assert.equal((await main.run('status')).handoffs[0].record.id, workerId)
  await main.run('ack', id, 'w', workerId)
  assert.deepEqual((await main.run('status')).handoffs, [])
})

test('readers stay read-only while sharing a checkout with a writer', async (t) => {
  const { parent, tree } = fixture(t)
  const { child } = await parent()
  const writer = child('w', tree)
  await writer.register()
  for (const thread of ['r1', 'r2']) {
    const reader = child(thread, tree, 'investigator')
    assert.equal((await reader.register('read-only')).readOnly, true)
    assert.equal(await reader.read(), null)
    assert.match(await reader.check('git diff'), /read-only/)
    assert.match(await reader.edit(), /read-only/)
    assert.match(await reader.check('npm test'), /read-only/)
    for (const tool of [
      'delegate_task',
      'mcp__t3_code__delegate_task',
      'mcp__t3-code__delegate_task',
      'mcp__t3_code_direct__delegate_task',
      'spawn_agent',
      'mcp__files__move',
      'mcp__db__execute',
      'mcp__files__write_file',
      'mcp__t3_code__t3_thread_launch',
      'fake_t3_submit_output',
    ])
      assert.match(await reader.call(tool), /read-only/, tool)
  }
  assert.equal(await writer.edit(), null)
})

test('notebooks and patch moves respect the writer checkout and edits require targets', async (t) => {
  const { parent, repo, tree } = fixture(t)
  const { child } = await parent('claude')
  const writer = child('writer', tree)
  await writer.register()
  const notebook = (dir) => ({ notebook_path: join(dir, 'sample.ipynb') })
  assert.equal(await writer.call('NotebookEdit', notebook(tree)), null)
  assert.match(await writer.call('NotebookEdit', notebook(repo)), /outside/)
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'apply_patch']) {
    assert.match(await writer.call(tool), /target path/)
  }
  assert.match(await writer.call('Edit', { file_path: '  ' }), /target path/)
  assert.match(await writer.call('apply_patch', { path: 'fake', command: 'invalid' }), /target path/)
  const move = (dir) =>
    writer.call('apply_patch', {
      command: '*** Begin Patch\n*** Update File: a\n*** Move to: ' + join(dir, 'b') + '\n*** End Patch',
    })
  assert.equal(await move(tree), null)
  assert.match(await move(repo), /outside/)
})

test('old leases, generations and pending approvals do not block ordinary tasks', async (t) => {
  const { parent, state, repo } = fixture(t)
  const { main, child, id } = await parent()
  const session = store(state, 'p')
  const gate = { pending: { until: Date.now() + 300000 } }
  writeFileSync(session.file, JSON.stringify({ ...session.read(), generation: 7, gate }))
  writeFileSync(join(state, 'old.lease'), JSON.stringify({
    thread: 'former', id: randomUUID(), cwd: repo, access: 'write', generation: 8,
  }))
  const worker = child('w')
  const { assignmentId, ...record } = await worker.register()
  writeFileSync(store(state, 'w').file, JSON.stringify(record))
  assert.equal(await main.edit(), null)
  assert.equal(await worker.edit(), null)
  await worker.run('finish', record.id)
  assert.equal(session.finish(id, true), false)
})

test('a live assignment binds the checkout and role until the user takes over', async (t) => {
  const { t3, parent, repo, tree } = fixture(t)
  const { child, id } = await parent('antigravity')
  const worker = child('w', tree)
  const checkout = (worktreePath) =>
    t3.run(
      "UPDATE orchestration_v2_projection_threads SET payload_json=? WHERE thread_id='w'",
      JSON.stringify({ worktreePath }),
    )
  checkout(repo)
  await assert.rejects(worker.register(), /no current delegation/)
  checkout(tree)
  const active = await worker.register()
  assert.equal(await worker.edit(), null)
  assert.match(await worker.call('write_file', { Path: join(repo, 'file') }), /outside/)
  assert.match(await worker.call('edit_file', {}), /target path/)
  checkout(repo)
  assert.match(await worker.edit(), /revoked/)
  assert.equal((await worker.run('status')).revoked, true)
  checkout(null)
  assert.equal(await worker.edit(), null)
  const change = (line) =>
    t3.run(
      "UPDATE orchestration_v2_projection_subagents SET payload_json=? WHERE child_thread_id='w'",
      JSON.stringify({ prompt: line }),
    )
  for (const line of [
    'CONTINUITY p stale feature',
    'CONTINUITY other ' + id + ' feature',
    'CONTINUITY p ' + id + ' feature extra',
    'CONTINUITY p ' + id + ' feature.test',
    'CONTINUITY p ' + id + ' verifier',
    'follow-up',
  ]) {
    change(line)
    assert.match(await worker.edit(), /revoked/, line)
    assert.match(await worker.dispatch(), /revoked/, line)
  }
  change('CONTINUITY p ' + id + ' feature')
  t3.end('w')
  t3.delegate('p', 'w', 'CONTINUITY p ' + id + ' feature')
  assert.match(await worker.edit(), /revoked/)
  assert.equal((await worker.run('status')).active.id, active.id)
  t3.end('w')
  t3.turn('w', 'user')
  assert.equal(await worker.edit(), null)
})

test('a known worker needs current T3 evidence even without a delegated prefix', async (t) => {
  const { parent, t3, agent, repo } = fixture(t)
  const { child } = await parent()
  const worker = child('w')
  const active = await worker.register()
  assert.match(await agent('codex', 'w', repo, { session_id: 'other' }).edit(), /revoked/)
  for (const update of ["status='unknown'", "status='cancelled'", "child_thread_id='absent'"]) {
    t3.run('UPDATE orchestration_v2_projection_subagents SET ' + update)
    assert.match(await worker.edit(), /revoked/)
    assert.match(await worker.dispatch(), /revoked/)
    assert.equal((await worker.run('status')).revoked, true)
  }
  assert.ok((await worker.run('finish', active.id)).finished)
})
