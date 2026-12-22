// test-environment: mxc
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { store } from './store.mjs'
import { cli, fixture, here, init, providers } from './hooks-fixture.mjs'

function testRuntime(home) {
  const install = join(home, 'Programs/T3WorkerSandbox')
  const id = '1234567890abcdef'
  const root = join(install, 'releases/pstack-' + id)
  for (const dir of [join(install, 'ops'), join(root, 'bin'), join(root, 'sandbox')])
    mkdirSync(dir, { recursive: true })
  writeFileSync(join(install, 'ops/pstack-release.txt'), id)
  copyFileSync(process.execPath, join(root, 'bin/node.exe'))
  writeFileSync(join(root, 'sandbox/desktop.mjs'), `
    import { spawnSync } from 'node:child_process'
    export function verify({ cwd }, [, ...args]) {
      if (process.env.INTERRUPT_RUN) throw Error('interrupted')
      delete process.env.NODE_TEST_CONTEXT
      const { stdout, stderr, status } = spawnSync(process.execPath, ['--test-reporter=tap', ...args], { cwd, encoding: 'utf8' })
      return { stdout, stderr, exitCode: status }
    }
  `)
}

test('a failing required suite blocks PASS+NOTES', async t => {
  const { home, repo, tree, t3, agent, parent, record, env } = fixture(t)
  testRuntime(home)
  const git = init(repo)
  git('remote', 'add', 'origin', 'https://github.com/fixture/repo.git')
  const base = git('rev-parse', 'HEAD').toString().trim()
  writeFileSync(join(repo, 'broken.test.mjs'), "import test from 'node:test'; test('broken', () => { if (!process.env.RETRY_RUN) throw Error('broken') })")
  git('add', 'broken.test.mjs')
  git('-c', 'user.name=Test', '-c', 'user.email=local@example.org', 'commit', '-m', 'broken')
  const head = git('rev-parse', 'HEAD').toString().trim()
  git('worktree', 'add', '--detach', tree, head)
  const { main, id } = await parent()
  const requireArgs = ['require', id, 'fixture/repo', '3', 'main', head, base, 'broken.test.mjs']
  const thread = t3.desktop('p', 'verify', 'test', tree, 'Check the head', 'codex')
  const worker = agent('codex', thread, tree)
  const { active } = await worker.run('worker')
  const verify = (...files) => promisify(execFile)(process.execPath, [cli, 'verify', 'node', '--test', ...files], {
    cwd: tree, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
  })
  const attest = () => worker.run('attest', active.id, 'fixture/repo', '3', 'main', head, base, 'PASS+NOTES')
  const suite = 'broken.test.mjs'
  const fails = error => error.code === 1 && /fail 1/.test(error.stdout)
  await assert.rejects(verify(suite), error => fails(error) && /Inspection only/.test(error.stderr))
  await main.run(...requireArgs)
  await assert.rejects(verify(), error => fails(error) && /Inspection only/.test(error.stderr))
  await assert.rejects(attest(), /broken\.test\.mjs/)
  await assert.rejects(verify(suite), fails)
  assert.equal(record(thread).runs.suites[suite].fail, 1)
  await assert.rejects(attest(), /broken\.test\.mjs/)
  env.RETRY_RUN = '1'
  await verify(suite)
  await attest()
  const receipt = () => record('p').gate.receipts['fixture/repo#3']
  assert.equal(receipt().runs.suites[suite].pass, 1)
  await main.run(...requireArgs)
  assert.ok(receipt())
  env.INTERRUPT_RUN = '1'
  await assert.rejects(verify(suite), /interrupted/)
  assert.equal(record(thread).runs.suites[suite].exitCode, null)
  assert.equal(receipt(), undefined)
  await assert.rejects(attest(), /broken\.test\.mjs/)
  delete env.INTERRUPT_RUN
  await verify(suite)
  await attest()
  for (const [index, value] of [[4, 'release'], [5, base], [6, head], [7, 'other.test.mjs']]) {
    await main.run(...requireArgs.with(index, value))
    assert.equal(receipt(), undefined)
    await assert.rejects(attest(), /target|other\.test\.mjs/)
    await main.run(...requireArgs)
    await assert.rejects(attest(), /broken\.test\.mjs/)
  }
})

for (const provider of providers) {
  test(provider + ' discovers tools and coordinates local PR tracking', async t => {
    const { main } = await fixture(t).parent(provider)
    for (const tool of ['ToolSearch', 'TodoWrite', 'WebSearch', 'WebFetch', 'tool_search',
      'list_resources', 'view_file_outline', 'list_mcp_resources', 'list_mcp_resource_templates'])
      assert.equal(await main.call(tool), null, tool)
    for (const tool of ['watch_pull_request', 'unwatch_pull_request', 'link_pull_request',
      'link_pull_requests', 'link_issue', 'read_pull_request_guide']) {
      assert.equal(await main.call('mcp__t3_code__' + tool), null)
      assert.match(await main.call('mcp__other__' + tool), /Poteto main/)
      assert.match(await main.call('t3-code.' + tool, { environmentId: 'remote' }), /Poteto main/)
    }
    assert.match(await main.call('mcp__other__ToolSearch'), /Poteto main/)
  })

  test(provider + ' gates a local T3 squash merge on independent verification and one approval', async t => {
    const { repo, tree, t3, agent, parent, record, env, home } = fixture(t)
    const git = init(repo)
    testRuntime(home)
    const origin = 'https://github.com/fixture/repo.git'
    git('remote', 'add', 'origin', origin)
    const base = git('rev-parse', 'HEAD').toString().trim()
    writeFileSync(join(repo, 'pass.mjs'), "import test from 'node:test'; test('ok', () => {})")
    writeFileSync(join(repo, 'extra.mjs'), "throw Error('extra')")
    git('add', 'pass.mjs', 'extra.mjs')
    git('-c', 'user.name=Test', '-c', 'user.email=local@example.org', 'commit', '-m', 'head')
    const head = git('rev-parse', 'HEAD').toString().trim()
    git('worktree', 'add', '--detach', tree, head)
    const { main, id } = await parent(provider)
    const role = provider === 'claude' ? 'test' : 'review'
    const thread = t3.desktop('p', 'inspect', role, tree, 'Check the head', provider)
    const worker = agent(provider, thread, tree)
    const { active } = await worker.run('worker')
    const target = { repository: 'fixture/repo', number: 7, method: 'squash', expectedHeadSha: head }
    const request = (args = {}, caller = main) => {
      const input = { ...target, ...args }
      return provider === 'antigravity'
        ? caller.call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'pull_request_merge',
            Arguments: JSON.stringify(input) })
        : caller.call(provider === 'claude' ? 'mcp__t3-code__pull_request_merge' :
          'mcp__t3_code__pull_request_merge', input)
    }
    const attest = ['attest', active.id, target.repository, '7', 'main', head, base]
    assert.match(await request(), /receipt/)
    assert.match(await request({}, worker), /read-only/)
    assert.equal(await worker.call('ToolSearch'), null)
    await assert.rejects(worker.run(...attest.with(2, 'other/repo'), 'PASS'), /origin/i)
    await assert.rejects(worker.run(...attest.with(5, base), 'PASS'), /exact clean PR head/)
    await assert.rejects(worker.run(...attest.with(6, 'b'.repeat(40)), 'PASS'), /merge-base/)
    assert.equal(record('p').gate, undefined)
    await worker.run(...attest, 'FAIL')
    assert.match(await request(), /receipt/)
    const requirement = ['require', id, ...attest.slice(2), 'pass.mjs']
    const command = 'node "' + cli + '" ' + requirement.join(' ')
    assert.match(await worker.check(command), /Only the main/)
    for (const bad of [' ../escape', ' && echo x', ' "$HOME"', ' more.mjs'])
      assert.ok(await main.check(command + bad))
    await main.run(...requirement)
    await assert.rejects(worker.run(...attest, 'PASS'), /pass\.mjs/)
    await assert.rejects(promisify(execFile)(process.execPath, [cli, 'verify', 'node', '--test', 'pass.mjs', 'extra.mjs'], {
      cwd: tree, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
    }), error => error.code === 1 && /fail 1/.test(error.stdout))
    await worker.run(...attest, 'PASS')
    assert.equal(record('p').gate.receipts['fixture/repo#7'].verifier, active.id)
    await worker.run('finish', active.id)
    t3.end(thread)
    await assert.rejects(promisify(execFile)(process.execPath, [cli, ...attest, 'FAIL'], {
      env: { ...env, T3CODE_THREAD_ID: thread }, cwd: tree, windowsHide: true,
    }), /assignment|registration|verifier/i)

    // Substitute only the external GitHub read in the hook subprocess.
    const mock = join(home, 'github.cjs')
    writeFileSync(mock, `
      const cp = require('node:child_process')
      const exec = cp.execFileSync
      cp.execFileSync = (file, args, options) => {
        if (file !== 'gh') return exec(file, args, options)
        require('node:assert/strict').deepEqual(args.slice(0, 5), ['pr', 'view', '7', '--repo', 'fixture/repo'])
        return process.env.PR_FACTS
      }
      require('node:module').syncBuiltinESMExports()
    `)
    env.NODE_OPTIONS = '--require "' + mock.replaceAll('\\', '/') + '"'
    const facts = { number: 7, url: 'https://github.com/fixture/repo/pull/7', state: 'OPEN', isDraft: false,
      mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', headRefOid: head, baseRefName: 'main', baseRefOid: base }
    env.PR_FACTS = JSON.stringify(facts)
    for (const args of [{ number: undefined }, { number: '7' }, { repository: undefined }, { method: undefined },
      { expectedHeadSha: undefined }, { expectedHeadSha: base }, { method: 'merge' }, { auto: true },
      { stack: true }, { environmentId: 'remote' }, { environmentId: '' }, { other: true }])
      assert.ok(await request(args), JSON.stringify(args))
    for (const tool of ['pull_request_merge', 'mcp__other__pull_request_merge', 'merge_pull_request'])
      assert.match(await main.call(tool, target), /Poteto main/)
    assert.match(await main.call('call_mcp_tool', { ServerName: 'other', ToolName: 'pull_request_merge',
      Arguments: target }), /Poteto main/)
    assert.match(await request({}, agent(provider, 'p', tree)), /project root/)
    const nested = provider === 'antigravity'
      ? { rootConversationId: 'native:p', conversationId: 'nested' } : { agent_id: 'nested' }
    assert.match(await request({}, agent(provider, 'p', repo, nested)), /separate T3 worktree/)
    assert.match(await main.check('gh pr merge 7 --repo fixture/repo --squash --match-head-commit ' + head), /Poteto main/)
    assert.match(await main.check('git push --force origin HEAD'), /Poteto main/)
    assert.equal(record('p').gate.pending, undefined)
    const evidence = await request()
    assert.ok(evidence.includes('fixture/repo#7 at ' + head))
    assert.match(evidence, /pass.mjs: 1 passed, 0 failed, 0 skipped/)
    assert.match(evidence, /extra.mjs: 0 passed, 1 failed/)
    assert.match(evidence, /approve pstack/)
    const prompt = 'approve pstack ' + record('p').gate.pending.code
    const approval = provider === 'antigravity'
      ? { hookEventName: 'PreInvocation', invocationNum: 0, conversationId: 'native:p', lastUserInput: prompt }
      : { hook_event_name: 'UserPromptSubmit', session_id: 'native:p', prompt }
    execFileSync(process.execPath, [cli, 'hook', provider], {
      cwd: repo, env, input: JSON.stringify(approval), windowsHide: true,
    })
    git('remote', 'set-url', 'origin', 'https://github.com/other/repo.git')
    assert.match(await request(), /origin/i)
    git('remote', 'set-url', 'origin', origin)
    for (const drift of [{ number: 8 }, { url: 'https://github.com/other/repo/pull/7' },
      { baseRefName: 'other' }, { baseRefOid: head }, { headRefOid: base }, { isDraft: true }]) {
      env.PR_FACTS = JSON.stringify({ ...facts, ...drift })
      assert.ok(await request(), JSON.stringify(drift))
    }
    env.PR_FACTS = JSON.stringify(facts)
    assert.equal(await request(), null)
    assert.match(await request(), /approve pstack/)
  })

  test(provider + ' confines an active desktop main even without the desktop-workers marker', async t => {
    const { repo, tree, agent, parent, env, record, t3 } = fixture(t)
    const git = init(repo)
    const { main, id } = await parent(provider)
    const prefix = 'node "' + cli + '" '
    const command = '[IO.File]::Open("plugin/hooks/guard.mjs", "Open", "Write").Close()'
    for (const denied of [
      main.check(command), main.edit(), main.call('exec_command', { cmd: command }),
      main.call('apply_patch', { command: '*** Update File: plugin/hooks/guard.mjs' }),
      main.call('mcp__unknown__read'), main.call('spawn_agent'), main.call('Agent'),
      main.call('mcp__t3_code__t3_thread_launch'), main.call('mcp__t3_code__t3_thread_send', { threadId: 'other' }),
      main.call('call_mcp_tool', { ServerName: 'other', ToolName: 'task_status', Arguments: {} }),
      main.call('call_mcp_tool', { ServerName: 't3-code', ToolName: 'task_status', Arguments: {}, tool_name: 'run' }),
      main.call('exec_command', { cmd: prefix + 'status', shell: 'other' }),
      main.check(prefix + 'read ../other'), main.check(prefix + 'verify node -e test'),
      main.check(prefix + 'audit ../plan.md "progress"'), main.check(prefix + 'status && git status'),
      main.check('git status'), main.check(prefix + 'worker'), main.check(prefix + 'finish wrong'),
    ]) assert.match(await denied, /Poteto main/)
    assert.equal(record('p').generation, undefined)
    assert.equal(await main.read(), null)
    assert.equal(await main.call('update_plan'), null)
    assert.equal(await main.call('t3-code-direct.t3_thread_wait'), null)
    assert.equal(await main.call('mcp__t3_code__orchestrator_capabilities'), null)
    assert.equal(await main.dispatch(), null)
    git('worktree', 'add', '-b', 'worker', tree)
    const threadId = t3.desktop('p', 'job', 'implementation', tree, 'build', provider)
    const send = () => main.call('mcp__t3_code__t3_thread_send', { threadId, message: 'progress' })
    assert.equal(await send(), null)
    t3.end(threadId)
    assert.match(await send(), /Poteto main/)
    assert.match(await agent(provider, 'p', repo, { session_id: 'wrong' }).read(), /Unverified/)
    assert.match(await agent(provider, 'other', repo, { session_id: 'native:p' }).edit(), /Unverified/)
    for (const args of ['guide skill', 'guide dispatch', 'read "tracked"', 'verify git status', 'verify node --test',
      'audit plan.md "progress"', 'audit decisions.tsv "row\\tvalue"'])
      assert.equal(await main.check(prefix + args), null, args)
    const run = (cwd, ...args) => promisify(execFile)(process.execPath, [cli, ...args], {
      cwd, env: { ...env, T3CODE_THREAD_ID: 'p' }, windowsHide: true,
    })
    writeFileSync(join(repo, 'tracked'), 'example')
    assert.equal((await run(repo, 'read', 'tracked')).stdout, 'example')
    await assert.rejects(run(tree, 'read', 'tracked'), /project root/)
    await assert.rejects(run(repo, 'audit', 'plan.md', 'progress'), /Windows Worker Sandbox/)
    await assert.rejects(run(repo, 'verify', 'git', 'status'), /Windows Worker Sandbox/)
    writeFileSync(join(repo, 'host.test.mjs'), "// test-environment: host\nimport 'koffi'")
    for (const files of [[], ['tracked', 'host.test.mjs']])
      await assert.rejects(run(repo, 'verify', 'node', '--test', ...files), /host.test.mjs is a host-only test/)
    await assert.rejects(run(repo, 'verify', 'node', '--test', 'tracked'), /Windows Worker Sandbox/)
    await assert.rejects(run(repo, 'artifact', 'test.txt', 'progress'), /desktop main/)
    await main.run('save', id, 'inspected', 'delegate')
    await main.run('finish', id)
    assert.equal(await main.edit(), null)
    await assert.rejects(run(repo, 'audit', 'plan.md', 'progress'), /Active desktop main/)
  })
}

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
        active.generation,
      ],
      [tree, 'thread:delegated-task:c', 'p', id, false, 1],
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
      const write = () => who === main ? who.check('node "' + cli + '" audit plan.md "step"') : who.edit()
      assert.equal(await write(), null)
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
      const progress = who === main ? 'build checked' : 'built; 50% (a|b) > c & d'
      assert.deepEqual(await who.run('save', taskId, progress, 'test'), { saved: taskId })
      assert.equal(await write(), null)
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
            last_token_usage: { total_tokens: used }, model_context_window: 100,
          } } },
        ]
      : [{
          type: 'assistant', sessionId: id, isSidechain: false,
          message: { role: 'assistant', model: 'claude-opus-5-5', usage: {
            input_tokens: used, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
          } },
        }]
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    return { hook_event_name: 'PostToolUse', session_id: id, transcript_path: file }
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
        T3CODE_THREAD_ID: thread, CLAUDE_CODE_MAX_CONTEXT_TOKENS: '100',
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
  await main.run('finish', id)
  assert.match(await orphan.read(), /cancelled or replaced/)
  assert.match(await orphan.edit(), /cancelled or replaced/)
  await main.run('begin', 'another task')
  assert.match(await orphan.edit(), /cancelled or replaced/)
  await assert.rejects(orphan.register(), /cancelled or replaced/)
  t3.end('b')
  t3.turn('b', 'user')
  assert.equal(await orphan.edit(), null)
})

test('a parent recovers audit access only after T3 proves the writer and descendants stopped', async (t) => {
  const { t3, parent, record } = fixture(t)
  const { main, child } = await parent()
  const audit = () => main.check('node "' + cli + '" audit plan.md "progress"')
  assert.equal(await audit(), null)
  assert.equal(record('p').generation, 1)
  const worker = child('w')
  const { id: workerId, generation } = await worker.register()
  assert.equal(generation, 2)
  assert.equal(await worker.edit(), null)
  assert.match(await audit(), /leased to thread w, generation 2/)
  assert.equal(await main.check('node "' + cli + '" verify git status'), null)
  assert.equal(await main.dispatch(), null)
  assert.equal(await main.call('mcp__t3_code__task_status'), null)
  assert.match(await main.call('mcp__files__move'), /Poteto main/)

  t3.delegate('w', 'deep')
  await worker.run('finish', workerId)
  assert.match(await audit(), /leased to thread w/)
  t3.end('w')
  assert.match(await audit(), /descendants stopped/)
  t3.end('deep')
  assert.equal(await audit(), null)
  assert.equal(record('p').generation, 3)
})

test('a main acknowledges an encoded desktop thread by record ID', async (t) => {
  const { t3, repo, tree, agent, parent, record } = fixture(t)
  init(repo)('worktree', 'add', '--detach', tree, 'HEAD')
  const { main, id } = await parent()
  const thread = t3.desktop('p', 'name-1', 'implementation', tree)
  const worker = agent('codex', thread, tree)
  const { active } = await worker.run('worker')
  await worker.run('handoff', active.id, 'half built', 'finish it')
  t3.end(thread)
  const [handoff] = (await main.run('status')).handoffs
  assert.match(handoff.thread, /%3A/)
  assert.ok((await main.run('ack', id, handoff.record.id)).acknowledged)
  assert.equal(record(thread), null)
})

test('a dead worker loses its generation for good and its record can be closed', async (t) => {
  const { t3, parent } = fixture(t)
  const { main, child, id } = await parent()
  const worker = child('w')
  const { id: workerId } = await worker.register()
  await assert.rejects(main.run('ack', id, 'w', workerId), /No matching handoff/)
  t3.end('w')
  const next = child('n')
  assert.equal((await next.register()).generation, 2)
  t3.delegate('p', 'w', 'continue')
  assert.match(await worker.edit(), /revoked/)
  t3.end('n')
  assert.match(await worker.edit(), /revoked/)
  t3.end('w')
  assert.deepEqual((await main.run('status')).workers.map((w) => w.thread).sort(), ['n', 'w'])
  assert.ok((await main.run('ack', id, 'w', workerId)).acknowledged)
})

test('a handoff must be acknowledged, and only one replacement wins the race', async (t) => {
  const { t3, parent } = fixture(t)
  const { main, child, id } = await parent()
  const worker = child('w')
  const { id: workerId } = await worker.register()
  await worker.run('handoff', workerId, 'half built', 'finish it')
  assert.match(await worker.edit(), /awaiting acknowledgement/)
  t3.end('w')
  const rivals = ['r1', 'r2', 'r3'].map((thread) => child(thread))
  await assert.rejects(rivals[0].register(), /Acknowledge its handoff/)
  await main.run('ack', id, 'w', workerId)
  const results = await Promise.allSettled(rivals.map((rival) => rival.register()))
  const won = results.filter((result) => result.status === 'fulfilled')
  assert.equal(won.length, 1)
  assert.equal(won[0].value.generation, 2)
})

test('readers share a checkout with one writer, and no one writes into another checkout', async (t) => {
  const { t3, parent, tree, agent } = fixture(t)
  const { main, child } = await parent()
  const writer = child('w', tree)
  await writer.register()
  for (const thread of ['r1', 'r2']) {
    const reader = child(thread, tree, 'investigator')
    const { readOnly, generation } = await reader.register('read-only')
    assert.deepEqual([readOnly, generation], [true, 1])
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
  const intruder = { file_path: join(tree, 'file') }
  assert.match(await main.call('Edit', intruder), /Poteto main/)
  const nested = agent('claude', 'p', tree, { agent_id: 'sub' })
  assert.match(await nested.edit(), /separate T3 worktree/)
  t3.end('w')
  assert.match(await main.call('Edit', intruder), /Poteto main/)
})

test('notebooks and patch moves respect the writer checkout and edits require targets', async (t) => {
  const { parent, repo, tree } = fixture(t)
  const { main, child } = await parent('claude')
  const writer = child('writer', tree)
  await writer.register()
  const notebook = (dir) => ({ notebook_path: join(dir, 'sample.ipynb') })
  assert.equal(await writer.call('NotebookEdit', notebook(tree)), null)
  assert.match(await writer.call('NotebookEdit', notebook(repo)), /outside/)
  assert.match(await main.call('NotebookEdit', notebook(tree)), /Poteto main/)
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

test('records from the previous version keep working without a lease', async (t) => {
  const { parent, state, record, repo } = fixture(t)
  const { main, child } = await parent()
  const worker = child('w')
  await worker.register()
  for (const name of readdirSync(state)) {
    const path = join(state, name)
    if (name.endsWith('.lease')) rmSync(path)
    else {
      const { generation, sinceSave, assignmentId, ...old } = JSON.parse(readFileSync(path, 'utf8'))
      writeFileSync(path, JSON.stringify(old))
    }
  }
  assert.equal((await main.run('status')).active.cwd, repo)
  assert.equal(await worker.edit(), null)
  assert.match(await main.check('node "' + cli + '" audit plan.md "progress"'), /leased to thread w/)
  assert.equal(record('p').generation, undefined)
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

test('a current worker cannot write with missing or mismatched lease identity', async (t) => {
  const { parent, state, tree } = fixture(t)
  const { child, main } = await parent()
  const worker = child('w')
  await worker.register()
  const path = join(
    state,
    readdirSync(state).find((name) => name.endsWith('.lease')),
  )
  const lease = JSON.parse(readFileSync(path))
  for (const change of [
    { thread: 'x' },
    { id: 'x' },
    { parentThread: 'x' },
    { parentId: 'x' },
    { cwd: tree },
    { generation: 2 },
    { access: 'read-only' },
  ]) {
    writeFileSync(path, JSON.stringify({ ...lease, ...change }))
    assert.match(await worker.edit(), /Stale checkout generation|Damaged checkout lease/)
  }
  assert.equal((await worker.run('status')).revoked, true)
  rmSync(path)
  assert.match(await worker.edit(), /Stale checkout generation/)
  assert.match(await worker.dispatch(), /Stale checkout generation/)
  assert.equal((await worker.run('status')).revoked, true)
  assert.match(await main.check('node "' + cli + '" audit plan.md "progress"'), /Missing checkout lease/)
  await assert.rejects(child('replacement').register(), /Missing checkout lease/)
})
