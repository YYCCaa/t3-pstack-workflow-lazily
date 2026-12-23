import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { store } from '../continuity/store.mjs'
import { bridge } from './bridge.mjs'
import { fixture } from './fixture.mjs'
import { nativeProvider } from './native.mjs'
import { codexEvents, geminiEvents } from './native-fixture.mjs'
import { limit } from './relay.mjs'

const serverRoot = process.env.T3_MXC_SERVER_ROOT || resolve('../.audit/t3-0.1.16/apps/server')
const models = { codex: 'gpt-5.4', antigravity: 'gemini-4-neon' }
const headers = { 'content-type': 'text/event-stream; charset=utf-8' }
const baseTools = ['checkpoint', 'digest', 'edit', 'patch', 'read', 'shell']
const names = body => (body.tools[0].functionDeclarations ?? body.tools).map(t => t.name).sort()

function setup(t) {
  let api
  t.after(() => api?.close())
  const { repo, home } = fixture(t)
  const registry = join(home, 'registry')
  const root = join(home, 'host')
  mkdirSync(root)
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  const record = store(registry, 'main').begin({ cwd: repo, goal: 'protected turns' })
  const requests = []
  const script = []
  const revoked = new Set()
  const providers = new Map()
  for (const [driver, model] of Object.entries(models)) {
    const factory = nativeProvider(serverRoot, driver, {
      apiKey: 'host-only-' + driver,
      fetch(url, init) {
        const id = requests.push({ url, ...init, body: JSON.parse(init.body) })
        const step = script.shift()
        if (typeof step === 'function') return step(init.signal)
        if (!step) throw Error('Unexpected request')
        const { text, name, args } = step
        const events = driver === 'codex'
          ? codexEvents(model, 'resp_' + id, name
            ? { type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id,
                name, arguments: JSON.stringify(args), status: 'completed' }
            : { type: 'message', id: 'msg_' + id, role: 'assistant', status: 'completed',
                content: [{ type: 'output_text', text, annotations: [] }] })
          : geminiEvents(model, name ? { functionCall: { name, args } } : { text })
        return new Response(events, { headers })
      },
    })
    providers.set(driver, { driver, factory, verified: m => model === m && !revoked.has(driver) })
  }
  api = bridge({ root, registry, providers, enabled: () => true, authorizeMain: () => true,
    authorize: () => true, grants: () => ({}), transcript: () => 'scoped-audit-text' })
  async function open(driver, role = 'main') {
    const modelSelection = { instanceId: driver, model: models[driver] }
    const threadId = role === 'main' ? 'main' : 'thread:delegated-task:' + role
    if (role !== 'main') await api.reserve({
      ...modelSelection, parentThread: 'main', commandId: role, requestId: role,
      role, goal: 'inspect', isolation: 'worktree',
    })
    const cwd = role === 'main' ? repo : api.workspace(threadId).worktreePath
    const input = { threadId, modelSelection, providerSessionId: 'session-' + role, runtimePolicy: { cwd } }
    await api.prepare(input, false)
    const fallback = { driver, openSession() { assert.fail('Unrestricted provider') } }
    assert.deepEqual(api.adapter(input, fallback), { protected: true, driver })
    await api.prepare(input, true)
    api.adapter(input, undefined)
    return { driver, threadId, modelSelection, providerSessionId: input.providerSessionId,
      cwd, signal: AbortSignal.timeout(45000), prompt: 'first-private-question' }
  }
  return { api, open, script, requests, revoked, repo, registry, audit: '.audit/poteto/' + record.id }
}

for (const driver of Object.keys(models)) {
  test(driver + ' main uses host credentials, local T3 delegation and only its own text history', async t => {
    const { api, open, requests, script, audit, repo, registry } = setup(t)
    const calls = []
    const server = createServer(async (req, res) => {
      let data = ''
      for await (const chunk of req) data += chunk
      calls.push({ auth: req.headers.authorization, ...JSON.parse(data).params })
      res.end(JSON.stringify({ result: { structuredContent: { taskId: 'protected-child' } } }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    const input = await open(driver)
    input.mcpServers = { 't3-code': { type: 'http', url: 'http://127.0.0.1:' + server.address().port,
      headers: { Authorization: 'Bearer local-t3-secret' } }, extra: { command: 'untrusted-mcp-command' } }
    const path = audit + '/plan.md'
    script.push(
      { name: 'edit', args: { path, text: 'checked' } },
      { name: 'edit', args: { path: 'tracked', text: 'forbidden' } },
      { name: 'delegate_task', args: { task: 'inspect', role: 'test', clientRequestId: 'job' } },
      { name: 'checkpoint', args: { done: 'delegated inspection', next: 'review results' } },
      { text: 'first-private-answer' },
      { text: 'second-answer' },
    )
    assert.equal(await api.turn(input), 'first-private-answer')
    assert.equal(await api.turn({ ...input, prompt: 'next-question' }), 'second-answer')
    assert.equal(readFileSync(join(repo, path), 'utf8'), 'checked')
    assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].auth, 'Bearer local-t3-secret')
    assert.equal(calls[0].name, 'delegate_task')
    assert.equal(calls[0].arguments.isolation, 'worktree')
    assert.deepEqual(calls[0].arguments.target, { providerInstanceId: driver, model: models[driver] })
    const saved = store(registry, 'main').read()
    assert.equal(JSON.parse(readFileSync(join(repo, audit, 'checkpoint.json'), 'utf8')).done, 'delegated inspection')
    assert.equal(saved.done, 'delegated inspection')
    assert.equal(saved.next, 'review results')
    assert.equal(requests.length, 6)
    for (const { url, method, headers, body, redirect } of requests) {
      assert.equal(method, 'POST')
      assert.equal(redirect, 'error')
      if (driver === 'codex') {
        assert.equal(url, 'https://api.openai.com/v1/responses')
        assert.equal(headers.Authorization, 'Bearer host-only-codex')
        assert.equal(body.store, false)
        assert.equal(body.stream, true)
        assert.equal(body.model, models.codex)
      } else {
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse')
        assert.equal(headers['x-goog-api-key'], 'host-only-antigravity')
      }
      assert.doesNotMatch(JSON.stringify(body), /host-only-|local-t3-secret|untrusted-mcp-command/)
      assert.deepEqual(names(body), [...baseTools, 'orchestrator_capabilities', 'delegate_task', 'task_status', 'task_cancel'].sort())
      const instructions = body.instructions ?? body.systemInstruction.parts[0].text
      assert.ok(!instructions.includes(repo))
      for (const name of ['plan.md', 'decisions.tsv', 'resume.md', 'evidence/', 'scratch/'])
        assert.ok(instructions.includes(audit + '/' + name))
      assert.match(instructions, /Delegate production edits.*delegate_task/)
      assert.match(instructions, /Call checkpoint yourself.*done.*next.*Never delegate this save/)
    }
    const result = requests[2].body
    const output = result.input ?? result.contents
    assert.match(JSON.stringify(output), /only for orchestration.*delegate_task/)
    assert.doesNotMatch(JSON.stringify(output), /EPERM|node:fs/)
    assert.match(JSON.stringify(requests[3].body), /protected-child/)
    const next = JSON.stringify(requests[5].body)
    assert.match(next, /first-private-question.*first-private-answer.*next-question/)
    assert.doesNotMatch(next, /protected-child/)
  })
}

test('native verifiers add artifacts and only implementations edit the worktree', async t => {
  const { api, open, requests, script, repo, registry, audit } = setup(t)
  const main = await open('codex')
  script.push({ text: 'main-only-answer' })
  await api.turn(main)
  for (const [driver, role, extra] of [
    ['antigravity', 'test', []], ['codex', 'implementation', ['commit']], ['antigravity', 'review', ['transcript']],
  ]) {
    const input = await open(driver, role)
    const implementation = role === 'implementation'
    if (role === 'review') script.push({ name: 'transcript', args: {} })
    script.push(implementation ? { name: 'edit', args: { path: 'tracked', text: role } } :
      { name: 'artifact', args: { name: 'notes.txt', text: role } },
      { name: 'checkpoint', args: { done: role, next: 'return results' } }, { text: 'Done' })
    assert.equal(await api.turn({ ...input, prompt: 'worker-question' }), 'Done')
    const body = requests.at(-1).body
    const tools = implementation ? baseTools : ['artifact', 'checkpoint', 'digest', 'read', 'shell']
    assert.deepEqual(names(body), [...tools, ...extra].sort())
    const path = '.audit/poteto/' + store(registry, input.threadId).read().id + '/checkpoint.json'
    assert.ok(JSON.stringify(body).includes(path))
    assert.ok(!JSON.stringify(body).includes(audit))
    assert.equal(JSON.parse(readFileSync(join(repo, path), 'utf8')).done, role)
    assert.doesNotMatch(JSON.stringify(body), /main-only-answer|first-private-question|delegate_task/)
    if (role === 'review') assert.match(JSON.stringify(body), /scoped-audit-text/)
    assert.equal(readFileSync(join(input.cwd, 'tracked'), 'utf8'), implementation ? role : 'original')
    if (!implementation) {
      const record = store(registry, input.threadId).read()
      const stamp = new Date(record.createdAt).toISOString().replaceAll(':', '-')
      const output = [record.role, record.id, 'inspect', stamp, 'notes.txt'].join('/')
      assert.ok(JSON.stringify(body).includes(output))
      assert.equal(readFileSync(join(repo, output), 'utf8'), role)
    }
    assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  }
})

test('protected turn refuses mismatched bindings and unsafe input before fetch', async t => {
  const { api, open, requests } = setup(t)
  const input = await open('codex')
  for (const change of [
    { driver: 'antigravity' }, { driver: 'claudeAgent' }, { providerSessionId: 'other' },
    { threadId: 'other' }, { cwd: join(input.cwd, 'other') }, { prompt: ' ' }, { signal: {} },
    { modelSelection: { ...input.modelSelection, model: 'other' } },
    { modelSelection: { ...input.modelSelection, instanceId: 'other' } }, { modelSelection: undefined },
    { mcpServers: { 't3-code': { type: 'http', url: 'http://example.invalid', headers: { Authorization: 'bad' } } } },
  ]) await assert.rejects(api.turn({ ...input, ...change }))
  assert.equal(requests.length, 0)
})

test('only a matching projection of the live protected session can reopen', async t => {
  const { api, open } = setup(t)
  const { driver, threadId, providerSessionId, cwd, modelSelection } = await open('codex')
  const projection = { driver, id: providerSessionId, cwd, providerInstanceId: modelSelection.instanceId,
    model: modelSelection.model }
  const input = { threadId, runtimePolicy: { cwd }, modelSelection, providerSessionId,
    resumeFromSession: projection }
  await api.prepare(input, true)
  assert.deepEqual(api.adapter(input, undefined), { protected: true, driver })
  assert.throws(() => api.adapter(input, { driver }))
  assert.throws(() => api.adapter({ ...input, initialNativeThreadId: 'native' }, undefined))
  for (const change of [{ id: 'other' }, { driver: 'antigravity' }, { providerInstanceId: 'other' },
    { model: 'other' }, { cwd: join(cwd, 'other') }]) {
    assert.throws(() => api.adapter({ ...input, resumeFromSession: { ...projection, ...change } }, undefined))
  }
})

test('host rejects redirects, invalid or unbounded SSE, and credential-bearing failures', async t => {
  const { api, open, script, requests } = setup(t)
  const input = await open('antigravity')
  const secret = 'host-only-antigravity'
  script.push(
    () => Response.redirect('https://example.invalid'),
    () => new Response(secret, { status: 403 }),
    () => { throw Error(secret) },
    () => new Response(geminiEvents(models.antigravity, { text: 'wrong mime' })),
    () => new Response(' '.repeat(limit) + geminiEvents(models.antigravity, { text: 'too long' }), { headers }),
    { text: secret },
  )
  for (let i = 0; i < 6; i++) {
    await assert.rejects(api.turn(input), err => {
      assert.equal(err.message, 'Protected model turn failed')
      assert.equal(err.cause, undefined)
      return true
    })
  }
  assert.equal(requests.length, 6)
})

test('caller abort, child cancellation and enrollment revocation abort pending host fetches', async t => {
  const { api, open, script, revoked } = setup(t)
  const parent = await open('codex')
  const tester = await open('antigravity', 'test')
  const reviewer = await open('antigravity', 'review')
  const controller = new AbortController()
  for (const [input, stop] of [
    [{ ...parent, signal: controller.signal }, () => controller.abort()],
    [tester, () => api.cancel(tester.threadId)],
    [reviewer, () => revoked.add('antigravity')],
    [parent, () => revoked.add('codex')],
  ]) {
    const started = Promise.withResolvers()
    script.push(signal => {
      started.resolve(signal)
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const turn = api.turn(input)
    const pending = await Promise.race([started.promise, turn])
    await assert.rejects(api.turn(input), /already running/)
    const cancelled = assert.rejects(turn, { name: 'AbortError' })
    await stop()
    await cancelled
    assert.ok(pending.aborted)
  }
})
