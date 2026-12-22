// test-environment: mxc
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { store } from './store.mjs'
import { assignment } from './t3.mjs'
import { cli, fixture, here, init, providers } from './hooks-fixture.mjs'

for (const provider of providers) {
  for (const role of ['review', 'test']) {
    test(provider + ' ' + role + ' can switch only a clean assigned worktree to a required detached head', async t => {
      const { repo, tree, t3, agent, parent, env } = fixture(t)
      const git = init(repo)
      const base = git('rev-parse', 'HEAD').toString().trim()
      git('worktree', 'add', '-b', 'inspection', tree, base)
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'head')
      const head = git('rev-parse', 'HEAD').toString().trim()
      const { main, id } = await parent(provider)
      const thread = t3.desktop('p', role, role, tree, 'Verify', provider)
      const worker = agent(provider, thread, tree)
      await worker.run('worker')
      const check = (cmd, cwd = tree) => provider === 'codex'
        ? worker.call('exec_command', { cmd, workdir: cwd })
        : agent(provider, thread, cwd).check(cmd)
      const command = 'git switch --detach ' + head
      assert.ok(await check(command))
      await main.run('require', id, 'fixture/repo', '7', 'main', head, base, 'suite.mjs')
      assert.equal(await check(command), null)
      if (provider === 'codex')
        assert.ok(await agent(provider, thread, repo).call('exec_command', { cmd: command, workdir: tree }))
      if (provider === 'claude') assert.ok(await worker.call('Bash', { command, cwd: repo }))
      if (provider === 'antigravity') {
        assert.ok(await worker.call('run_command', { CommandLine: command, workdir: repo }))
        assert.ok(await worker.call('run_command', { CommandLine: command, Cwd: repo }))
        assert.equal(await worker.call('run_command', { CommandLine: command, Cwd: tree }), null)
        const run = extra => agent(provider, thread, tree, extra).check(command)
        assert.equal(await run({ cwd: undefined }), null)
        assert.equal(await run({ workspacePaths: [tree, repo] }), null)
        assert.ok(await run({ cwd: undefined, workspacePaths: [tree, repo] }))
        assert.ok(await run({ cwd: undefined, workspacePaths: [] }))
      }
      git('-C', tree, 'switch', '--detach', head)
      assert.equal(git('-C', tree, 'rev-parse', 'HEAD').toString().trim(), head)
      assert.equal(git('-C', tree, 'branch', '--show-current').toString().trim(), '')
      assert.ok(await check(command, repo))
      for (const cmd of ['git switch inspection', 'git switch --detach ' + base, command + ' --force', command + ' && git status'])
        assert.ok(await check(cmd))
      git('config', 'core.hooksPath', '.hooks')
      assert.match(await check(command), /hooksPath/)
      git('config', '--unset', 'core.hooksPath')
      Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '' })
      assert.match(await check(command), /hooksPath/)
      env.GIT_CONFIG_COUNT = '0'
      writeFileSync(join(tree, 'dirty'), 'dirty')
      assert.match(await check(command), /clean assigned worktree/)
    })
  }

  test(provider + ' requires explicit registration and confines verification roles', async t => {
    const { t3, home, repo, state, agent, parent, record, env } = fixture(t)
    const git = init(repo)
    const { main, id } = await parent(provider)
    for (const isolation of [undefined, 'shared'])
      assert.match(await main.call('mcp__t3_code_direct__delegate_task', { isolation }), /worktree/)
    assert.equal(await main.dispatch(), null)
    const wrapped = { ServerName: 't3-code', ToolName: 'delegate_task',
      Arguments: { isolation: 'worktree', clientRequestId: 'test', role: 'general' } }
    assert.match(await main.call('call_mcp_tool', wrapped), /role/)
    wrapped.Arguments.role = 'review'
    assert.equal(await main.call('call_mcp_tool', wrapped), null)
    const jobs = []
    for (const [role, expected] of [['implementation','implementation'], ['test','tester'], ['review','auditor']]) {
      const cwd = join(home, role)
      git('worktree', 'add', '-b', role, cwd)
      const thread = t3.desktop('p', role, role, cwd, 'CONTINUITY other forged verifier', provider)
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
      assert.match(await agent(provider, thread, repo).check(register), /assigned worktree/)
      assert.match(await agent(provider, thread, cwd, { session_id: 'wrong' }).check(register), /unverified/)
      assert.match(await worker.edit(), /Register/)
      assert.match(await worker.check('git status'), /Register/)
      assert.match(await worker.check(register + ' implementation'), /Register/)
      assert.match(await worker.call('exec_command', { cmd: register, shell: 'other' }), /Register/)
      assert.match(await worker.call('exec_command', { cmd: register, command: 'other' }), /Register/)
      assert.match(await worker.call('exec_command', { cmd: register, workdir: repo }), /assigned worktree/)
      assert.equal(await worker.call('exec_command', { cmd: register, workdir: cwd }), null)
      assert.equal(await worker.check(register), null)
      assert.equal(record(thread), null)
      const r = (await worker.run('worker')).active
      assert.equal((await worker.run('worker')).active.id, r.id)
      assert.match(await nested.read(), /unverified/)
      assert.match(await worker.call('call_mcp_tool', wrapped), /read-only|delegation/)
      assert.equal(await worker.read(), null)
      assert.equal(r.parentId, id)
      assert.equal(r.assignmentId, thread.replace('thread:', 'node:'))
      assert.equal(r.role, expected)
      assert.equal(r.cwd, cwd)
      assert.equal(r.models, 'feature: pinned/model')
      const writer = role === 'implementation'
      assert.equal(r.readOnly, !writer)
      assert.equal(store(state, thread).canWrite(r), writer)
      assert.equal((await worker.run('status')).revoked, false)
      assert.equal(record(thread).id, r.id)
      if (writer) {
        assert.match(await worker.check('node "' + cli + '" attest ' + r.id + ' fixture/repo 7 main head base PASS'), /verifier/)
        assert.match(await worker.call('t3-code.pull_request_merge'), /guarded/)
        assert.equal(await worker.edit(), null)
        assert.equal(await worker.check('npm test'), null)
        assert.match(await worker.call('Edit', { file_path: join(repo, 'tracked') }), /outside/)
      } else {
        assert.match(await worker.edit(), /Windows Worker Sandbox/)
        assert.match(await worker.check('git status'), /read-only/)
        assert.match(await worker.check('npm test'), /read-only/)
        assert.match(await worker.call('apply_patch', { patch: 'change' }), /read-only/)
        assert.match(await worker.call('mcp__unknown__read'), /read-only/)
        assert.match(await worker.call('spawn_agent'), /read-only/)
        assert.match(await worker.dispatch(), /read-only/)
        const artifact = 'node "' + cli + '" artifact report.txt "Checks passed"'
        assert.equal(await worker.check(artifact), null)
        assert.match(await worker.check(artifact + ' && npm test'), /read-only/)
        assert.match(await worker.check(artifact.replace('report.txt', '../report.txt')), /read-only/)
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
    const { t3, state, agent, repo, tree, record } = fixture(t)
    const git = init(repo)
    mkdirSync(state, { recursive: true })
    writeFileSync(join(state, 'desktop-workers'), '1')
    t3.open('parent')
    t3.project('parent', repo)
    t3.turn('parent')
    const main = agent(provider, 'parent', repo)
    assert.equal(await main.edit(), null)
    if (provider === 'antigravity') {
      for (const args of [
        { ToolName: 'resolve-library-id', Arguments: '{}' },
        { ToolName: 'list' },
        { ToolName: 'tool_call', Arguments: {} },
        { ToolName: 'custom', Arguments: 'opaque' },
        {},
      ]) assert.equal(await main.call('call_mcp_tool', { ServerName: 'context7', ...args }), null)
    }
    assert.match(await main.call('mcp__t3_code_direct__delegate_task', { role: 'test' }), /worktree/)
    assert.match(await main.call('mcp__t3-code__tool_call', { name: ' delegate_task ', arguments: {} }), /worktree/)
    assert.equal(await main.dispatch(), null)
    for (const role of ['implementation', 'test', 'review']) {
      const cwd = join(tree, role)
      git('worktree', 'add', '-b', role, cwd)
      const id = t3.desktop('parent', role, role, cwd, 'Verify', provider)
      const worker = agent(provider, id, cwd)
      assert.match(await worker.edit(), /Register/)
      assert.match(await worker.check('node "' + cli + '" verify git status'), /Register/)
      const { active } = await worker.run('worker')
      assert.equal(active.plain, true)
      assert.equal((await worker.run('worker')).active.id, active.id)
      assert.equal(active.readOnly, role !== 'implementation')
      if (!active.readOnly) assert.equal(await worker.edit(), null)
      else {
        assert.match(await worker.edit(), /read-only/)
        const verify = 'node "' + cli + '" verify '
        for (const cmd of ['git diff HEAD', 'git status --short', 'node --test test.mjs'])
          assert.equal(await worker.check(verify + cmd), null)
        for (const cmd of ['git push', 'node --test ../x', 'node -e bad', 'git log > file', 'cmd /c dir'])
          assert.match(await worker.check(verify + cmd), /read-only/)
      }
      t3.end(id, 'cancelled')
      assert.match(await worker.edit(), /Inactive/)
    }
    assert.equal(record('parent'), null)
  })
}

test('desktop hooks deny missing or unrelated checkouts and stale assignments before registration', async t => {
  const { t3, home, repo, tree, agent, parent, record } = fixture(t)
  init(repo)
  init(tree)('worktree', 'add', '-b', 'elsewhere', join(home, 'other'))
  await parent()
  for (const [key, path, reason] of [
    ['shared', null, /worktree/], ['same', repo, /separate/],
    ['foreign', join(home, 'other'), /Wrong repository/], ['stale', tree, /Inactive/],
  ]) {
    const thread = t3.desktop('p', key, 'implementation', path)
    if (key === 'stale') t3.end(thread)
    assert.match(await agent('codex', thread, path ?? repo).read(), reason)
    assert.equal(record(thread), null)
  }
})

test('desktop reads require a live verifier in the assigned checkout and a regular file', async t => {
  const { t3, repo, tree, agent, parent, env } = fixture(t)
  init(repo)('worktree', 'add', '-b', 'worker', tree)
  await parent()
  const thread = t3.desktop('p', 'inspect', 'reviewer', tree)
  const worker = agent('codex', thread, tree)
  const path = 'src/test file.mjs'
  const source = 'throw Error("do not execute")\n'
  mkdirSync(join(tree, 'src'))
  writeFileSync(join(tree, path), source)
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
  assert.match(await check('& ' + explicit + 'read "' + path + '" & git status'), /read-only/)
  assert.equal((await read(path)).stdout, source)
  await assert.rejects(read(path, repo), /assigned worktree/)
  for (const file of ['../src/file', '/src/file', 'C:\\file', 'C:file', '\\\\host\\share', 'src//file',
    '.GIT/config', 'src/.git', 'src/.git. /config', 'git~1/config', 'file:stream',
    'NUL.txt', 'src/Lpt1', 'CON .txt', 'com¹.txt', 'src/../src/file', '$(whoami)']) {
    assert.match(await check(command.replace(path, file)), /read-only/, file)
    await assert.rejects(read(file), /relative/, file)
  }
  for (const extra of ['; git status', ' | whoami', ' && npm test', ' > out', ' other', '\nwhoami'])
    assert.match(await check(command + extra), /read-only/)
  await assert.rejects(read('src'), /regular file/)
  t3.end(thread, 'cancelled')
  await assert.rejects(read(path), /Active desktop/)
})

test('only an active desktop verifier can use the installed artifact writer', async t => {
  const { t3, repo, tree, home, agent, parent, env } = fixture(t)
  init(repo)('worktree', 'add', '-b', 'worker', tree)
  await parent()
  const thread = t3.desktop('p', 'report', 'verifier', tree)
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
  await assert.rejects(call(repo), /assigned worktree/)
  const command = 'node "' + cli + '" artifact report.txt "All passed"'
  for (const invalid of [
    command + ' extra', command + ' > out', command.replace('All passed', '$(whoami)'),
    command.replace('All passed', '%PATH%'), command.replace('All passed', 'x'.repeat(4097)),
    command.replace('report.txt', 'C:outside'), command.replace('report.txt', 'CON.txt'),
    command.replace(cli, join(tree, 'continuity.mjs')),
  ]) assert.match(await worker.check(invalid), /read-only/)
  t3.end(thread, 'cancelled')
  await assert.rejects(call(), /Active desktop/)
})

for (const provider of providers) {
  test(provider + ' keeps desktop workers bound to the dispatch run across parent follow-ups', async t => {
    const { t3, repo, tree, agent, parent } = fixture(t)
    init(repo)('worktree', 'add', '-b', 'worker', tree)
    await parent(provider)
    const thread = t3.desktop('p', 'job', 'implementation', tree, 'build', provider)
    const worker = agent(provider, thread, tree)
    const runs = 'orchestration_v2_projection_runs'
    const next = t3.turn('p')
    const followUp = status => t3.run(`UPDATE ${runs} SET status=? WHERE run_id=?`, status, next)
    followUp('queued')
    const { active } = await worker.run('worker')
    assert.equal(active.role, 'implementation')
    for (const status of ['preparing', 'waiting', 'running']) {
      followUp(status)
      assert.equal(await worker.edit(), null, status)
    }
    const dispatch = status =>
      t3.run(`UPDATE ${runs} SET status=? WHERE thread_id='p' AND run_id<>?`, status, next)
    dispatch('completed')
    assert.equal(await worker.edit(), null)
    for (const status of ['interrupted', 'failed', 'cancelled', 'rolled_back']) {
      dispatch(status)
      assert.match(await worker.edit(), /Inactive/, status)
    }
  })

  for (const later of [false, true]) {
    const when = later ? 'a later run' : 'the same run'
    test(provider + ' keeps registration through desktop retries in ' + when, async t => {
      const { t3, repo, tree, agent, parent } = fixture(t)
      init(repo)('worktree', 'add', '-b', 'worker', tree)
      await parent(provider)
      const thread = t3.desktop('p', 'job', 'review', tree, 'inspect', provider)
      const worker = agent(provider, thread, tree)
      const table = 'orchestration_v2_projection_turn_items'
      const { active } = await worker.run('worker')
      assert.equal(active.role, 'auditor')
      assert.equal(active.readOnly, true)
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
    const { t3, tree } = fixture(t)
    t3.open('p')
    t3.turn('p')
    const thread = t3.desktop('p', 'job', 'review', tree, 'inspect', provider)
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
  init(repo)('worktree', 'add', '-b', 'worker', tree)
  await parent()
  const thread = t3.desktop('p', 'job', 'implementation', tree)
  const worker = agent('codex', thread, tree)
  const table = 'orchestration_v2_projection_turn_items'
  const register = 'node "' + cli + '" worker'
  const set = (key, value) => t3.run(`UPDATE ${table} SET payload_json=json_set(payload_json,?,?)`, '$.' + key, value)
  for (const [key, valid, invalid] of [
    ['input.role', 'implementation', ['general', null, 'review', 'unknown']],
    ['input.isolation', 'worktree', ['shared', null]],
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
    "payload_json=json_set(payload_json,'$.input.isolation','shared')",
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
