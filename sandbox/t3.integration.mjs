import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { bridge } from './bridge.mjs'
import { claudeProvider } from './claude.mjs'
import { subscriptionProvider } from './subscription.mjs'
import { gpt, gemini, catalog } from './catalog-fixture.mjs'
import { toolRegistry } from './registry.mjs'
import { mainAudit } from './audit.mjs'
import { fixture, testerLayout } from './fixture.mjs'
import { store } from '../continuity/store.mjs'

const serverRoot = process.env.T3_MXC_SERVER_ROOT || resolve('../.audit/t3-0.1.16/apps/server')

test('the registry validates requests before calling the host and scopes tools to each role', async () => {
  const { z } = createRequire(join(serverRoot, 'package.json'))('zod')
  const calls = []
  for (const [role, extra] of Object.entries({
    main: ['orchestrator_capabilities', 'delegate_task', 'task_status', 'task_cancel'], tester: [], auditor: ['transcript'], implementation: ['commit'],
  })) {
    const verifier = role === 'tester' || role === 'auditor'
    const layout = role === 'main' ? mainAudit('active-record') : verifier ? testerLayout : undefined
    const tools = toolRegistry(z, { role, layout, sessionId: 'session', call(id, request) {
      calls.push({ id, request })
      if (request.op === 'read' || request.op === 'edit') throw Error('private host details')
      if (request.op === 'checkpoint') throw Error('private host details')
      return { exitCode: 1 }
    } })
    assert.deepEqual(tools.map(t => t.name).sort(),
      ['shell', 'read', ...(verifier ? ['artifact'] : ['edit', 'patch']), 'digest', 'checkpoint', ...extra].sort())
    const invoke = (name, args) => tools.find(t => t.name === name).invoke(args)
    assert.equal((await invoke('shell', { argv: [] })).isError, true)
    assert.equal((await invoke('read', { path: 'tracked', op: 'commit' })).isError, true)
    assert.equal(calls.length, 0)
    const failure = await invoke('read', { path: 'tracked' })
    assert.equal(failure.isError, true)
    assert.doesNotMatch(failure.content[0].text, /private/)
    assert.equal((await invoke('shell', { argv: ['test'] })).isError, true)
    assert.deepEqual(calls.pop(), { id: 'session', request: { op: 'shell', argv: ['test'] } })
    assert.deepEqual(calls.pop(), { id: 'session', request: { op: 'read', path: 'tracked' } })
    const edit = await invoke(verifier ? 'artifact' : 'edit', { path: 'private-marker', text: 'secret' })
    assert.equal(edit.isError, true)
    assert.doesNotMatch(edit.content[0].text, /private|secret/)
    if (role === 'main') {
      const result = JSON.parse(edit.content[0].text)
      assert.equal(result.exitCode, 1)
      assert.match(result.stderr, /delegate_task/)
      assert.match(result.stderr, /\.audit\/poteto\/active-record\/plan\.md/)
      assert.doesNotMatch(result.stderr, /Return to the parent|access denied/i)
    } else assert.equal(edit.content[0].text, 'Operation refused. Return to the parent.')
    const failed = await invoke('checkpoint', { done: 'inspect', next: 'review' })
    assert.equal(failed.isError, true)
    if (layout) assert.match(failed.content[0].text, /Checkpoint failed/)
    else assert.equal(failed.content[0].text, 'Operation refused. Return to the parent.')
    calls.length = 0
  }
})

async function connect(server) {
  let serial = 0
  const requests = new Map()
  const transport = {
    async start() {}, async close() {},
    async send(message) {
      if (message.id) requests.get(message.id)(message)
    },
  }
  await server.connect(transport)
  const rpc = (method, params) => new Promise(resolve => {
    requests.set(++serial, resolve)
    transport.onmessage({ jsonrpc: '2.0', id: serial, method, params })
  })
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  transport.onmessage({ jsonrpc: '2.0', method: 'notifications/initialized' })
  return async (name, args) => {
    const reply = await rpc('tools/call', { name, arguments: args })
    if (reply.error || reply.result.isError) throw Error(reply.error?.message ?? reply.result.content[0].text)
    return JSON.parse(reply.result.content[0].text)
  }
}

test('each T3 catalog route exposes the registered output path and creates a verifier artifact', async t => {
  let api
  t.after(() => api?.close())
  const { repo, home } = fixture(t)
  const registry = join(home, 'registry')
  const root = join(home, 'host')
  mkdirSync(root)
  store(registry, 'parent').begin({ goal: 'catalog', cwd: repo })
  const models = { codex: gpt, antigravity: gemini, claudeAgent: catalog.map(([id]) => id) }
  const subscription = subscriptionProvider(serverRoot)
  const claude = await claudeProvider(serverRoot)
  const providers = new Map(Object.entries(models).map(([driver, ids]) =>
    [driver, { driver, factory: driver === 'claudeAgent' ? claude : subscription, verified: id => ids.includes(id) }]))
  api = bridge({ root, registry, providers, enabled: () => true, authorize: () => true, grants: () => ({}) })
  assert.throws(() => api.workspace('thread:delegated-task:unregistered'), /binding/)
  for (const [driver, ids] of Object.entries(models)) for (const model of ids) {
    const id = driver + '-' + model
    const modelSelection = { instanceId: driver, model }
    await api.reserve({ ...modelSelection, parentThread: 'parent', requestId: id, commandId: id,
      goal: 'inspect', role: 'review', isolation: 'worktree' })
    const threadId = 'thread:delegated-task:' + id
    const cwd = api.workspace(threadId).worktreePath
    const input = { threadId, modelSelection, providerSessionId: id, runtimePolicy: { cwd } }
    api.adapter(input, { driver })
    const record = store(registry, threadId).read()
    const stamp = new Date(record.createdAt).toISOString().replaceAll(':', '-')
    const base = 'auditor/' + record.id + '/inspect/' + stamp + '/'
    const args = { name: 'route.txt', text: id }
    if (driver === 'claudeAgent') {
      const options = api.claude({ ...input, options: { cwd, model } })
      assert.equal(options.model, model)
      const call = await connect(options.mcpServers.sandbox.instance)
      assert.deepEqual(await call('artifact', args), { path: base + args.name })
    } else {
      let step = 0
      const answer = await api.turn({ ...input, cwd, driver, prompt: 'verify', signal: AbortSignal.timeout(30000),
        generate(prompt) {
          assert.ok(prompt.includes(base))
          if (!step++) return { kind: 'tool', text: '', name: 'artifact', arguments: JSON.stringify(args) }
          assert.ok(prompt.includes(base + args.name))
          return { kind: 'final', text: id, name: '', arguments: '' }
        },
      })
      assert.equal(answer, id)
    }
    assert.equal(readFileSync(join(repo, base, args.name), 'utf8'), id)
    await api.cancel(threadId)
  }
})

test('T3 Claude SDK routes only enrolled tools into an admitted MXC assignment', {timeout:60000}, async t => {
  let api
  t.after(() => api?.close())
  const { repo, home } = fixture(t)
  const root = join(home, 'host')
  const registry = join(home, 'registry')
  mkdirSync(root)
  const parent = store(registry,'parent')
  const task = parent.begin({ goal: 'verify T3', cwd: repo })
  let verified = true
  const provider = { driver: 'claudeAgent', factory: await claudeProvider(serverRoot), verified: () => verified }
  let enabled = true
  let accepted = false
  api = bridge({ root, registry, authorize: (thread, parent, id, child, bound) => !bound || accepted,
    enabled: () => enabled,
    providers: new Map([['claudeAgent', provider]]), grants: () => ({}) })
  const spec = { parentThread: 'parent', commandId: 'command:mcp:probe:delegate-task:1', requestId: 'one',
    instanceId: 'claudeAgent', model: 'test', goal: 'inspect', role: 'test', isolation: 'worktree' }
  await assert.rejects(api.reserve({ ...spec, instanceId: 'unknown' }), /enrolled/)
  for (const isolation of ['shared', undefined]) await assert.rejects(api.reserve({ ...spec, isolation }))
  verified = false
  await assert.rejects(api.reserve(spec), /enrolled/)
  verified = true
  await api.reserve(spec)
  await api.reserve(spec)
  assert.equal(parent.workers(task.id).length, 1)
  const threadId = 'thread:delegated-task:' + encodeURIComponent(spec.commandId)
  const { worktreePath: cwd } = api.workspace(threadId)
  const input = { threadId, providerSessionId: 'ps', runtimePolicy: { cwd },
    modelSelection: { instanceId: spec.instanceId, model: spec.model } }
  assert.throws(() => api.adapter(input, { driver: 'claudeAgent' }), /revoked/)
  accepted = true
  await assert.rejects(api.prepare(input, true))
  assert.throws(() => api.adapter(input, undefined))
  assert.throws(() => api.adapter(input, { driver: 'codex' }))
  assert.throws(() => api.adapter({ ...input, expectedDriver: 'codex' }, { driver: 'claudeAgent' }))
  assert.throws(() => api.adapter({ ...input, providerSessionId: undefined }, undefined), /binding/)
  api.adapter(input, { driver: 'claudeAgent' })
  api.adapter(input, undefined)
  for (const change of [{ instanceId: 'other' }, { model: 'changed' }]) {
    const changed = { ...input, modelSelection: { ...input.modelSelection, ...change } }
    assert.throws(() => api.adapter(changed, undefined))
    await assert.rejects(api.prepare(changed, true))
    assert.throws(() => api.claude({ ...changed, options: { cwd } }))
  }
  assert.throws(() => api.claude({ ...input, threadId: 'other', options: { cwd } }))
  assert.throws(() => api.claude({ ...input, options: { cwd, model: 'wrong' } }))
  assert.throws(() => api.adapter({ ...input, threadId: 'parent' }, undefined), /Protected/)
  assert.throws(() => api.claude({ ...input, options: { cwd: repo } }), /verified/)
  assert.throws(() => api.adapter({ ...input, providerSessionId: 'other' }, {}), /binding/)
  const options = api.claude({ ...input, options: { cwd, tools: ['Bash'], mcpServers: { untrusted: {} } } })
  assert.deepEqual(options.tools, [])
  assert.deepEqual(Object.keys(options.mcpServers), ['sandbox'])
  assert.equal(options.strictMcpConfig, true)
  const call = await connect(options.mcpServers.sandbox.instance)
  const run = async (name, args) => {
    const res = await call(name, args)
    assert.equal(res.exitCode, 0, res.stderr)
    return res.stdout
  }
  assert.ok(options.allowedTools.includes('mcp__sandbox__artifact'))
  const artifact = { name: 'check.txt', text: 'verified' }
  const { path } = await call('artifact', artifact)
  assert.ok(path.startsWith('tester/' + store(registry, threadId).read().id + '/inspect/'))
  await assert.rejects(call('artifact', { ...artifact, text: 'overwrite' }))
  assert.equal(readFileSync(join(repo, path), 'utf8'), 'verified')
  assert.equal(await run('read', { path: 'tracked' }), 'original')
  await assert.rejects(call('edit', { path: 'tracked', text: 'bad' }))
  await assert.rejects(call('patch', { path: 'tracked', before: 'original', after: 'bad' }))
  await assert.rejects(call('shell', { argv: [process.execPath,'-e',
    'require("fs").writeFileSync(process.argv[1],"bad")',join(repo, 'tracked')] }), /EPERM/)
  assert.equal(readFileSync(join(repo,'tracked'), 'utf8'), 'original')
  await assert.rejects(call('Bash', { command: 'whoami' }))
  verified = false
  assert.throws(() => api.guard(threadId, 'ps')(threadId))
  await assert.rejects(call('artifact', { name: 'late', text: 'bad' }))
  await assert.rejects(call('read', { path: 'tracked' }))
  enabled = false
  await assert.rejects(call('read', { path: 'tracked' }))
  await api.cancel(threadId)
  assert.throws(() => api.adapter(input, {}), /Retired/)
})

test('opt-in preload binds all roles to the parent projection before the first call', { timeout: 60000 }, t => {
  const { home, repo, base } = fixture(t)
  const data = join(home, 'userdata')
  const root = join(data, 'poteto-mxc')
  mkdirSync(root, { recursive: true })
  const roles = ['implementation', 'tester', 'auditor']
  const main = store(join(home, '.local/state/t3-pstack/continuity'), 'parent')
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  main.begin({ goal: 'three roles', cwd: repo })
  const policyFile = join(root, 'policy.json')
  writeFileSync(policyFile, JSON.stringify({
    enabled: true, claudeVerified: true, assignments: roles.map(role => ({ role, base, parentThread: 'parent' })),
    providers: {
      claudeAgent: { driver: 'claudeAgent', verified: true },
      worker: { driver: 'claudeAgent', verified: true, models: ['test'] },
      disabled: { driver: 'claudeAgent', verified: false },
      codex: { driver: 'codex', verified: true },
      antigravity: { driver: 'antigravity', verified: true },
    },
  }))
  const db = new DatabaseSync(join(data, 'statev2.sqlite'))
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE orchestration_v2_projection_subagents(subagent_id TEXT PRIMARY KEY, thread_id TEXT,
      child_thread_id TEXT, status TEXT, completed_at TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('parent','{"createdBy":"user"}',NULL,NULL);
  `)
  db.close()
  async function exercise(api, main, db, policyFile) {
    const { readFileSync, writeFileSync } = await import('node:fs')
    const settings = JSON.parse(readFileSync(policyFile))
    const cwd = main.read().cwd
    const input = { threadId: 'parent', runtimePolicy: { cwd }, providerSessionId: 'parent-session',
      modelSelection: { instanceId: 'claudeAgent', model: 'test' } }
    for (const instanceId of ['disabled', 'unknown'])
      await assert.rejects(api.prepare({ ...input, modelSelection: { instanceId, model: 'test' } }, false), /enrolled/)
    for (const [instanceId, model] of [['codex', 'gpt-6.3-astra'], ['antigravity', 'claude-opus-5-5']]) {
      const bound = { ...input, providerSessionId: 'keyless-' + instanceId, modelSelection: { instanceId, model } }
      await api.prepare(bound, false)
      assert.deepEqual(api.adapter(bound, { driver: instanceId }), { protected: true, driver: instanceId })
      const turn = { ...bound, driver: instanceId, cwd, prompt: 'inspect', signal: new AbortController().signal }
      await assert.rejects(api.turn(turn), /No bound/)
      const requests = []
      const answer = await api.turn({ ...turn, generate(prompt) {
        requests.push(prompt)
        return requests.length === 1
          ? { kind: 'tool', name: 'read', arguments: JSON.stringify({ path: 'tracked' }), text: '' }
          : { kind: 'final', name: '', arguments: '', text: 'checked' }
      } })
      assert.equal(answer, 'checked')
      assert.match(requests[1], /original/)
      await api.cancel('parent')
    }
    await api.prepare(input, false)
    api.adapter(input, { driver: 'claudeAgent' })
    const parent = api.claude({ ...input, options: { cwd } })
    const parentCall = await connect(parent.mcpServers.sandbox.instance)
    assert.equal((await parentCall('read', { path: 'tracked' })).stdout, 'original')
    const jobs = ['implementation', 'test', 'review'].map(role => ({
      role, parentThread: 'parent', requestId: role, goal: 'inspect', instanceId: 'worker',
      model: 'test', commandId: 'test:' + role, isolation: 'worktree',
    }))
    await assert.rejects(api.reserve({ ...jobs[0], model: 'other' }), /enrolled/)
    await Promise.all(jobs.map(job => api.reserve(job)))
    const records = main.workers(main.read().id)
    assert.deepEqual(records.map(r => r.role).sort(), ['auditor', 'implementation', 'tester'])
    assert.equal(new Set(records.map(r => r.cwd)).size, 3)
    for (const job of jobs) {
      const suffix = encodeURIComponent(job.commandId)
      const threadId = 'thread:delegated-task:' + suffix
      const cwd = api.workspace(threadId).worktreePath
      const input = { threadId, runtimePolicy: { cwd }, modelSelection: job, providerSessionId: job.role }
      const bind = () => api.adapter(input, { driver: 'claudeAgent' })
      assert.throws(bind, /revoked/)
      db.prepare('INSERT INTO orchestration_v2_projection_subagents VALUES (?,?,?, ?,NULL)')
        .run('node:delegated-task:' + suffix, 'parent', threadId, 'running')
      bind()
      const options = api.claude({ ...input, options: { cwd } })
      const call = await connect(options.mcpServers.sandbox.instance)
      assert.equal((await call('read', { path: 'tracked' })).stdout, 'original')
      if (job.role === 'review') {
        settings.providers.worker.verified = false
        writeFileSync(policyFile, JSON.stringify(settings))
        assert.equal((await parentCall('read', { path: 'tracked' })).stdout, 'original')
      } else {
        db.prepare("UPDATE orchestration_v2_projection_subagents SET status='cancelled' WHERE child_thread_id=?")
          .run(threadId)
      }
      await assert.rejects(call('read', { path: 'tracked' }))
      await api.cancel(threadId)
    }
    assert.equal(main.workers(main.read().id).length, 0)
    delete settings.providers
    writeFileSync(policyFile, JSON.stringify(settings))
    assert.equal((await parentCall('read', { path: 'tracked' })).stdout, 'original')
    db.exec("UPDATE orchestration_v2_projection_threads SET archived_at='revoked'")
    await assert.rejects(parentCall('read', { path: 'tracked' }))
    await api.close()
    db.close()
  }
  const script = `
    import assert from 'node:assert/strict'
    import { homedir } from 'node:os'
    import { DatabaseSync } from 'node:sqlite'
    import { store } from '${new URL('../continuity/store.mjs', import.meta.url)}'
    assert.equal(homedir(), process.env.T3CODE_HOME)
    await import('${new URL('./preload.mjs', import.meta.url)}')
    ${connect.toString()}
    await (${exercise.toString()})(globalThis.t3WorkerSandbox,
      store(${JSON.stringify(join(home, '.local/state/t3-pstack/continuity'))}, 'parent'),
      new DatabaseSync(${JSON.stringify(join(data, 'statev2.sqlite'))}), ${JSON.stringify(policyFile)})
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, T3CODE_HOME: home, T3_MXC_SERVER_ROOT: serverRoot },
    input: script, encoding: 'utf8', windowsHide: true, timeout: 50000,
  })
  assert.equal(child.status, 0, child.stderr)
})

test('main activation fences prior runtimes and exposes only scoped Claude tools', async t => {
  let api, server
  t.after(async () => { server?.close(); await api?.close() })
  const { repo, home } = fixture(t)
  const root = join(home, 'host')
  mkdirSync(root)
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  const registry = join(home, 'registry')
  const owner = store(registry, 'main')
  let enabled = true
  let verified = true
  const factory = await claudeProvider(serverRoot)
  api = bridge({ root, registry, enabled: () => enabled, authorizeMain: () => true,
    authorize: () => true, grants: () => ({}),
    providers: new Map([
      ['primary', { driver: 'claudeAgent', factory, verified: () => verified }],
      ['secondary', { driver: 'claudeAgent', factory, verified: model => model === 'review' }],
    ]) })

  const input = { threadId: 'main', providerSessionId: 'new', runtimePolicy: { cwd: repo },
    modelSelection: { instanceId: 'primary', model: 'test' } }
  const fallback = { driver: 'claudeAgent' }
  const old = api.guard('main', 'old')
  old('main')
  const record = owner.begin({ cwd: repo, goal: 'plan' })
  assert.throws(() => old('main'))
  assert.throws(() => api.adapter(input, fallback))
  await assert.rejects(api.prepare(input, true))
  await assert.rejects(api.prepare({ ...input, initialNativeThreadId: 'old' }, false))
  await api.prepare(input, false)
  assert.throws(() => api.adapter(input, { driver: 'antigravity' }))
  api.adapter(input, fallback)
  await assert.rejects(api.prepare({ ...input, modelSelection: { instanceId: 'secondary', model: 'review' } }, true))
  assert.throws(() => old('main'))
  const guard = api.guard('main', 'new')
  guard('main')
  assert.throws(() => api.claude({ ...input, options: { cwd: repo, resume: 'old' } }))
  const configure = options => api.claude({ ...input, options: { cwd: repo, ...options } })
  configure({ sessionId: 'native' })
  await api.prepare(input, false)
  api.adapter(input, fallback)
  assert.equal(configure({ resume: 'native' }).resume, 'native')
  for (const options of [
    { resume: 'old' }, { resume: 'native', sessionId: 'copy' },
    { resume: 'native', forkSession: true }, { resume: 'native', resumeSessionAt: 'earlier' },
  ]) assert.throws(() => configure(options))
  assert.equal(configure({ sessionId: 'other' }).sessionId, 'other')
  assert.throws(() => configure({ resume: 'native' }))
  assert.equal(configure({ resume: 'other' }).resume, 'other')
  const other = factory({ role: 'main', model: 'test', layout: mainAudit('other') })
  assert.throws(() => other({ resume: 'native' }, () => []))
  const env = { OpenAI_API_KEY: 'host-only', GEMINI_API_KEY: 'host-only', KEEP: 'yes' }
  assert.deepEqual(api.claude({ ...input, options: { cwd: repo } }, env).env, { KEEP: 'yes' })
  assert.deepEqual(api.claude({ ...input, options: { cwd: repo, env } }).env, { KEEP: 'yes' })
  const calls = []
  const { createServer } = await import('node:http')
  server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    calls.push({ ...JSON.parse(body).params, authorization: req.headers.authorization })
    if (calls.at(-1).name === 'orchestrator_capabilities') {
      const providers = ['secondary', 'missing'].map(providerInstanceId => ({
        providerInstanceId, canRunChildTask: true, displayName: 'private', models: [{ id: 'review' }, { id: 'hidden' }],
      }))
      res.end(JSON.stringify({ result: { structuredContent: { providers } } }))
      return
    }
    if (calls.at(-1).arguments.clientRequestId === 'bad') {
      const text = JSON.stringify({ code: 'model_unavailable', message: 'http://127.0.0.1 Bearer fixture at host()' })
      res.end(JSON.stringify({ result: { isError: true, content: [{ type: 'text', text }] } }))
      return
    }
    res.end(JSON.stringify({ result: { structuredContent: { taskId: 'child' } } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))

  const options = api.claude({ ...input, options: { cwd: repo, model: 'test[1m]', tools: ['Bash'],
    mcpServers: { other: {}, 't3-code': { type: 'http', url: 'http://127.0.0.1:' + server.address().port,
      headers: { Authorization: 'Bearer fixture' } } } } })
  assert.deepEqual(options.tools, [])
  assert.deepEqual(Object.keys(options.mcpServers), ['sandbox'])
  assert.doesNotMatch(JSON.stringify(options, (key, value) => key === 'instance' ? undefined : value), /Bearer fixture/)
  const call = await connect(options.mcpServers.sandbox.instance)
  const path = '.audit/poteto/' + record.id + '/plan.md'
  assert.ok(options.systemPrompt.includes(path))
  assert.ok(!options.systemPrompt.includes(repo))
  assert.match(options.systemPrompt, /Delegate production edits.*delegate_task/)
  await call('edit', { path, text: 'plan' })
  await call('patch', { path, before: 'plan', after: 'ready' })
  assert.equal((await call('read', { path })).stdout, 'ready')
  await assert.rejects(call('edit', { path: 'tracked', text: 'bad' }), /delegate_task/)
  await assert.rejects(call('shell', { argv: [process.execPath, '-e', "require('fs').writeFileSync('.git/HEAD','bad')"] }), /delegate_task/)
  await assert.rejects(call('commit', {}))
  await assert.rejects(call('t3_thread_launch', {}))
  owner.patch(record.id, { evidence: 'previous checks', workers: 'prior worker' })
  for (let i = 0; i < 16; i++)
    assert.equal((await call('read', { path })).stdout, 'ready')
  await assert.rejects(call('edit', { path: owner.file, text: 'overwrite' }), /delegate_task/)
  await assert.rejects(call('checkpoint', { done: ' ', next: 'delegate' }), /checkpoint.*done.*next/)
  await call('checkpoint', { done: 'checked files', next: 'delegate' })
  const local = JSON.parse(readFileSync(join(repo, '.audit/poteto', record.id, 'checkpoint.json'), 'utf8'))
  assert.equal(local.done, 'checked files')
  assert.equal(local.next, 'delegate')
  assert.equal(local.workers, undefined)
  const saved = store(registry, 'main').read()
  assert.equal(saved.id, record.id)
  assert.equal(saved.done, 'checked files')
  assert.equal(saved.next, 'delegate')
  assert.equal(saved.evidence, 'previous checks')
  assert.equal(saved.workers, 'prior worker')
  assert.equal(calls.length, 0)
  assert.equal((await call('read', { path })).stdout, 'ready')
  await assert.rejects(call('checkpoint', { done: saved.done, next: saved.next }), /checkpoint.*done.*next/)
  assert.equal(owner.read().done, 'checked files')
  const task = { task: 'test', role: 'test', clientRequestId: 'one' }
  await assert.rejects(call('delegate_task', { ...task, model: 'test', target: {
    providerInstanceId: 'primary', model: 'test',
  } }), /both model and target/)
  assert.deepEqual(await call('orchestrator_capabilities', { search: 'review' }),
    { providers: [{ providerInstanceId: 'secondary', models: ['review'] }] })
  assert.deepEqual(calls.pop().arguments, { search: 'review' })
  await assert.rejects(call('delegate_task', { ...task, clientRequestId: 'bad' }), error => {
    assert.match(error.message, /model is unavailable.*orchestrator_capabilities/)
    assert.doesNotMatch(error.message, /127\.0|Bearer|fixture|host\(/)
    return true
  })
  calls.pop()
  await call('delegate_task', task)
  for (const target of [{ providerInstanceId: 'missing', model: 'test' },
    { providerInstanceId: 'secondary', model: 'wrong' }])
    await assert.rejects(call('delegate_task', { ...task, target }), /not enrolled.*orchestrator_capabilities/)
  const target = { providerInstanceId: 'secondary', model: 'review', options: { effort: 'high' } }
  await call('delegate_task', { ...task, clientRequestId: 'two', target })
  await call('task_status', { taskId: 'child' })
  await call('task_cancel', { taskId: 'child' })
  assert.deepEqual(calls.map(c => c.name), ['delegate_task', 'delegate_task', 'task_status', 'task_cancel'])
  assert.ok(calls.every(c => c.authorization === 'Bearer fixture'))
  assert.equal(calls[0].arguments.isolation, 'worktree')
  assert.deepEqual(calls[0].arguments.target, { providerInstanceId: 'primary', model: 'test' })
  assert.equal(calls[1].arguments.isolation, 'worktree')
  assert.deepEqual(calls[1].arguments.target, target)
  await call('checkpoint', { done: 'prepared', next: 'review' })
  assert.equal(owner.read().done, 'prepared')
  await api.reserve({ parentThread: 'main', commandId: 'child', requestId: 'two', role: 'test',
    goal: 'test', instanceId: 'secondary', model: 'review', isolation: 'worktree' })
  const threadId = 'thread:delegated-task:child'
  const cwd = api.workspace(threadId).worktreePath
  api.adapter({ threadId, providerSessionId: 'worker', runtimePolicy: { cwd },
    modelSelection: { instanceId: 'secondary', model: 'review' } }, fallback)
  const worker = api.guard(threadId, 'worker')
  worker(threadId)
  verified = false
  assert.throws(() => guard('main'))
  await assert.rejects(call('task_status', { taskId: 'child' }))
  assert.equal(calls.length, 4)
  await api.cancel('main')
  assert.throws(() => worker(threadId))
  enabled = false
  assert.throws(() => api.adapter(input, fallback))
})
