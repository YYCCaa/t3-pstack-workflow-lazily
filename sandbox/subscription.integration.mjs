import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { subscriptionProvider } from './subscription.mjs'
import { claudeProvider } from './claude.mjs'
import { toolRegistry } from './registry.mjs'
import { checkpointLayout, mainAudit } from './audit.mjs'

const server = process.env.T3_MXC_SERVER_ROOT ?? resolve('../.audit/t3-0.1.16/apps/server')
const resolveServer = createRequire(join(server, 'package.json')).resolve
const { Effect, FileSystem, Layer } = await import(pathToFileURL(resolveServer('effect')))
const { sandboxBinding, withSandboxRunner, inheritSandboxRunner } =
  await import(pathToFileURL(join(server, 'src/sandboxGeneration.ts')))
const signal = new AbortController().signal
const final = { kind: 'final', name: '', arguments: '', text: 'checked' }
const read = { kind: 'tool', name: 'read', arguments: '{"path":"file"}', text: '' }
const factory = subscriptionProvider(server)
const layout = mainAudit('active-record')
const registry = (role, call) => z => toolRegistry(z, {
  role, layout: role === 'main' ? layout : checkpointLayout('worker-record'), call, sessionId: 'bound',
})

// T3 0.1.16 subscription catalogs. Production reads the instance snapshot on every request.
const gpt = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol',
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna']
const gemini = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'claude-opus-5-5', 'claude-sonnet-5-5']
const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
function instance(driverKind, models, runner) {
  const auth = { type: driverKind === 'codex' ? 'chatgpt' : 'oauth-personal', status: 'authenticated' }
  const snapshot = { auth, models: models.map(slug => ({ slug, isCustom: false })) }
  const native = withSandboxRunner({}, runner)
  return { instanceId: driverKind + '-secondary', driverKind, enabled: true, snapshot: {
    getSnapshot: Effect.succeed(snapshot),
  }, textGeneration: driverKind === 'codex' ? inheritSandboxRunner({}, native) : native, authState: auth }
}

for (const [driver, models] of [['codex', gpt], ['antigravity', gemini]]) {
  test(driver + ' passes every subscription selection unchanged to its instance runner', async () => {
    const received = []
    const provider = instance(driver, models, input => {
      received.push(input.modelSelection)
      return Effect.succeed(final)
    })
    const { sandboxGenerate } = sandboxBinding(provider, () => Effect.succeed(provider))
    for (const model of models) {
      const codex = driver === 'codex'
      const count = codex ? model.endsWith('luna') ? 5 : model === gpt[0] ? 7 : 6
        : [gemini[0], gemini[3]].includes(model) ? 4 : /carbon|^claude/.test(model) ? 3 : 0
      for (const value of [undefined, ...levels.slice(0, count)]) {
        const options = value ? [{ id: codex ? 'reasoningEffort' : 'thought_level', value }] : []
        if (codex && value) options.push({ id: 'serviceTier', value: 'priority' }, { id: 'cyberAccessProgram', value: 'standard' })
        const selection = { instanceId: provider.instanceId, model, options }
        const expected = structuredClone(selection)
        assert.deepEqual(await sandboxGenerate(selection, 'inspect', signal), final)
        assert.deepEqual(received.shift(), expected)
      }
    }
  })
  test(driver + ' refuses stale, custom, unsigned and API-key selections without a fallback', async () => {
    let calls = 0
    const provider = instance(driver, models, () => { calls++; return Effect.fail(Error('generation failed')) })
    const selection = { instanceId: provider.instanceId, model: models[0] }
    let current = provider
    const { sandboxGenerate } = sandboxBinding(provider, () => Effect.succeed(current))
    const run = (change = {}) => sandboxGenerate({ ...selection, ...change }, 'inspect', signal)
    await assert.rejects(run({ instanceId: driver }))
    await assert.rejects(run({ model: 'unknown' }))
    const snapshot = await Effect.runPromise(provider.snapshot.getSnapshot)
    snapshot.models[0].isCustom = true
    await assert.rejects(run())
    snapshot.models[0].isCustom = false
    current = { ...provider }
    await assert.rejects(run())
    current = provider
    const type = provider.authState.type
    provider.authState.type = 'apiKey'
    await assert.rejects(run())
    provider.authState.type = type
    provider.authState.status = 'unauthenticated'
    await assert.rejects(run())
    provider.authState.status = 'authenticated'
    assert.equal(calls, 0)
    await assert.rejects(run())
    assert.equal(calls, 1)
  })
}

test('protected Codex exec ignores user MCP servers and uses only current CLI flags', async () => {
  const { writeFakeCli } = await import(pathToFileURL(join(server, '../../packages/provider-testing/src/fakeCli.ts')))
  const NodeServices = await import(pathToFileURL(resolveServer('@effect/platform-node/NodeServices')))
  const { ServerConfig } = await import(pathToFileURL(join(server, 'src/config.ts')))
  const { makeCodexTextGeneration } = await import(pathToFileURL(join(server, 'src/textGeneration/CodexTextGeneration.ts')))
  const layer = ServerConfig.layerTest(server, { prefix: 'sandbox-codex-' }).pipe(Layer.provideMerge(NodeServices.layer))
  await Effect.runPromise(Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped()
    const log = join(directory, 'calls.jsonl')
    const binaryPath = writeFakeCli({ directory, name: 'codex', source: `
      import { appendFileSync, writeFileSync } from 'node:fs'
      const args = process.argv.slice(2)
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
      if (args.includes('mcp')) {
        console.log('[{"name":"user","enabled":true}]')
      } else {
        let prompt = ''
        for await (const chunk of process.stdin) prompt += chunk
        writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(${JSON.stringify(final)}))
        if (prompt === 'error') console.log('{"type":"item.completed","item":{"type":"error"}}')
        console.log('{"type":"turn.completed"}')
      }
    ` })
    const provider = instance('codex', [gpt[0]])
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
    provider.textGeneration = yield* makeCodexTextGeneration({ binaryPath }, env, provider.snapshot.getSnapshot)
    const { sandboxGenerate } = sandboxBinding(provider, () => Effect.succeed(provider))
    const run = prompt => sandboxGenerate({ instanceId: provider.instanceId, model: gpt[0] }, prompt, signal)
    assert.deepEqual(yield* Effect.promise(() => run('inspect')), final)
    const calls = (yield* fs.readFileString(log)).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(calls.flat().filter(arg =>
      /^(mcp_servers|features\.(connectors|codex_hooks|model_catalog_lookup|code_mode_host|pets|pets_creation)=)/.test(arg)), [])
    assert.deepEqual(calls.map(args => args[0]), ['exec'])
    const [args] = calls
    for (const flag of ['--ignore-user-config', '--ignore-rules', '--json', 'features.code_mode=false',
      'features.hooks=false', 'features.plugins=false', 'features.apps=false', 'read-only'])
      assert.ok(args.includes(flag), flag)
    assert.equal(args[args.indexOf('--model') + 1], gpt[0])
    yield* Effect.promise(() => assert.rejects(run('error'), { detail: 'Unexpected Codex event' }))
  }).pipe(Effect.scoped, Effect.provide(layer)))
})

test('the host accepts one role-scoped request at a time and drops interrupted or revoked output', async () => {
  for (const [role, extra] of Object.entries({
    main: ['delegate_task', 'task_status', 'task_cancel'], implementation: ['commit'], auditor: ['transcript'], tester: [],
  })) {
    const calls = []
    let revoked = false
    const turn = factory({ role, layout, bind() { if (revoked) throw Error('revoked') } })
    const run = (generate, pending = signal) => turn({ prompt: 'inspect', signal: pending, generate },
      registry(role, (id, request) => { calls.push([id, request]); return { stdout: 'sample' } }))
    let step = 0
    assert.equal(await run(input => {
      if (step++) { assert.match(input, /sample/); return final }
      const tools = JSON.parse(input.split('\n').at(-2))
      if (role === 'main') {
        assert.match(input, /\.audit\/poteto\/active-record\/decisions\.tsv for append-only/)
        assert.match(input, /Delegate production edits.*delegate_task/)
        assert.match(input, /Call checkpoint yourself.*done.*next.*Never delegate this save/)
      } else {
        assert.doesNotMatch(input, /active-record|delegate_task/)
        assert.match(input, /\.audit\/poteto\/worker-record\/checkpoint\.json/)
      }
      assert.deepEqual(tools.map(t => t.name), ['shell', 'read', 'edit', 'patch', 'digest', 'checkpoint', ...extra])
      return read
    }), 'checked')
    for (const invalid of [{ ...read, name: 'Bash' }, { ...read, name: role === 'main' ? 'commit' : 'delegate_task' },
      { ...read, arguments: '{"path":"file","op":"edit"}' }, { ...read, extra: true }, { ...final, name: 'read' }])
      await assert.rejects(run(() => invalid))
    const controller = new AbortController()
    await assert.rejects(run(() => { controller.abort(); return read }, controller.signal), { name: 'AbortError' })
    await assert.rejects(run(() => { revoked = true; return read }), /revoked/)
    assert.deepEqual(calls, [['bound', { op: 'read', path: 'file' }]])
  }
})

test('Claude SDK retains catalog options and removes unrestricted settings and billing overrides', async () => {
  const claude = await claudeProvider(server)
  const catalog = [
    ["claude-opus-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
    ["claude-opus-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
    ["claude-opus-4-8",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
    ["claude-opus-4-7",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["fastMode",[false,true]]]],
    ["claude-opus-4-6",[["effort",["low","medium","high","max","ultrathink"]],["fastMode",[false,true]],["contextWindow",["200k","1m"]]]],
    ["claude-opus-4-5",[["effort",["low","medium","high","max"]],["fastMode",[false,true]]]],
    ["claude-sonnet-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
    ["claude-sonnet-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]]]],
    ["claude-sonnet-4-6",[["effort",["low","medium","high","max","ultrathink"]],["contextWindow",["200k","1m"]]]],
    ["claude-haiku-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
    ["claude-haiku-4-5",[["thinking",[false,true]]]],
    ["claude-fable-5-2",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
    ["claude-fable-5-1",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
    ["claude-fable-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
  ]
  for (const [model, descriptors] of catalog) {
    const configure = claude({ role: 'tester', model })
    for (const [id, choices] of descriptors) for (const value of choices) {
      const selected = model + (value === '1m' ? '[1m]' : '')
      const options = configure({
        model: selected, effort: id === 'effort' ? value : undefined,
        settings: { [id === 'thinking' ? 'alwaysThinkingEnabled' : id]: value, hooks: {}, env: {} },
        env: { ANTHROPIC_API_KEY: 'blocked', ANTHROPIC_BASE_URL: 'blocked', CLAUDE_CODE_USE_VERTEX: '1' },
      }, registry('tester', assert.fail))
      assert.equal(options.model, selected)
      if (id === 'effort') assert.equal(options.effort, value)
      if (typeof value === 'boolean') assert.equal(options.settings[id === 'thinking' ? 'alwaysThinkingEnabled' : id], value)
      assert.deepEqual(options.env, {})
      assert.deepEqual(options.tools, [])
      assert.equal(options.settings.disableAllHooks, true)
      assert.equal(options.settings.hooks, undefined)
      assert.deepEqual(Object.keys(options.mcpServers), ['sandbox'])
    }
  }
})
