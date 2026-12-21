import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const release = dirname(dirname(process.execPath))
if (process.execPath !== join(release, 'bin/node.exe') || !existsSync(join(release, 'sandbox/bridge.mjs')))
  throw Error('Run verify-worker-catalog.mjs with the packaged release bin/node.exe')
console.log('Checking signed-in T3 catalogs and local worker tools with scripted replies. No live model calls.')
const protectedHome = join(homedir(), '.t3-mxc')
if (!existsSync(join(protectedHome, 'userdata/server-runtime.json')))
  throw Error('Protected catalog unavailable. Start the Windows Worker Sandbox backend.')
const policyPath = process.argv[2] ?? join(protectedHome, 'userdata/poteto-mxc/policy.json')
const policy = JSON.parse(readFileSync(policyPath, 'utf8'))
assert.equal(policy.enabled, true, 'Worker policy is disabled in ' + policyPath)

const load = file => import(pathToFileURL(join(release, file)))
const { bridge } = await load('sandbox/bridge.mjs')
const { claudeProvider } = await load('sandbox/claude.mjs')
const { subscriptionProvider } = await load('sandbox/subscription.mjs')
const { git } = await load('sandbox/worktree.mjs')
const { store } = await load('continuity/store.mjs')
const server = join(release, 'server')
const factories = {
  claudeAgent: await claudeProvider(server),
  codex: subscriptionProvider(server),
  antigravity: subscriptionProvider(server),
}

function catalog(profile) {
  const file = join(import.meta.dirname, '../sandbox/catalog.ps1')
  const rows = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-File', file, '-ProfileDir', profile],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }))
  return rows.filter(p => p.status === 'authenticated').map(p => ({ ...p, models: p.models.sort() }))
    .sort((a, b) => a.instance.localeCompare(b.instance))
}

const desktop = catalog(join(homedir(), '.t3'))
assert.deepEqual(catalog(protectedHome), desktop, 'Protected catalog differs from desktop')
for (const driver of Object.keys(factories))
  assert.ok(desktop.some(p => p.driver === driver && p.models.length), 'No signed-in models for ' + driver)

const registrations = new Map()
function captureTools(factory) {
  return context => {
    const configure = factory(context)
    return (options, registry) => configure(options, z => {
      const tools = registry(z)
      registrations.set(context.sessionId, { role: context.role, tools: new Map(tools.map(t => [t.name, t])) })
      return tools
    })
  }
}

const providers = new Map()
for (const { instance, driver, models } of desktop) {
  const entry = policy.providers?.[instance]
  assert.ok(entry?.driver === driver && entry.verified === true, 'Missing policy enrollment for ' + instance)
  if (entry.models !== undefined) {
    for (const model of models)
      assert.ok(Array.isArray(entry.models) && entry.models.includes(model), 'Policy excludes ' + instance + ' model ' + model)
  }
  providers.set(instance, { driver, verified: model => models.includes(model), factory: captureTools(factories[driver]) })
}

async function check(api, instanceId, driver, model, role, id) {
  const modelSelection = { instanceId, model }
  const threadId = 'thread:delegated-task:' + id
  await api.reserve({ ...modelSelection, parentThread: 'parent', commandId: id, requestId: id,
    role, goal: 'verify worker tools', isolation: 'worktree' })
  try {
    const cwd = api.workspace(threadId).worktreePath
    const input = { threadId, providerSessionId: id, modelSelection, runtimePolicy: { cwd } }
    await api.prepare(input, false)
    api.adapter(input, { driver })
    if (driver === 'claudeAgent') {
      const options = api.claude({ ...input, options: { cwd, model } })
      assert.equal(options.model, model)
      assert.deepEqual(options.tools, [])
      assert.ok(options.allowedTools.includes('mcp__sandbox__artifact'), 'Missing Claude artifact tool')
    } else {
      await api.turn({ ...input, driver, cwd, prompt: 'inspect', signal: AbortSignal.timeout(30000),
        generate(prompt) {
          assert.match(prompt, /"name"\s*:\s*"artifact"/, 'Missing subscription artifact tool')
          return { kind: 'final', name: '', arguments: '', text: 'checked' }
        } })
    }
    const registration = registrations.get(id)
    assert.equal(registration.role, role === 'review' ? 'auditor' : 'tester')
    const { tools } = registration
    assert.equal(tools.has('transcript'), role === 'review')
    for (const name of ['edit', 'patch', 'commit', 'delegate_task'])
      assert.ok(!tools.has(name), 'Unexpected worker tool ' + name)
    const artifact = await tools.get('artifact').invoke({ name: 'report.txt', text: model })
    assert.equal(artifact.isError, false, artifact.content[0].text)
    const record = store(registry, threadId).read()
    const stamp = new Date(record.createdAt).toISOString().replaceAll(':', '-')
    const path = [registration.role, record.id, 'verify-worker-tools', stamp, 'report.txt'].join('/')
    assert.deepEqual(JSON.parse(artifact.content[0].text), { path })
    assert.equal(readFileSync(join(repo, path), 'utf8'), model)
    if (tools.has('shell')) {
      const argv = [process.execPath, '-e', "require('fs').writeFileSync('tracked','changed')"]
      const result = await tools.get('shell').invoke({ argv })
      assert.equal(result.isError, true, 'Shell could write the checkout')
    }
    assert.equal(readFileSync(join(cwd, 'tracked'), 'utf8'), 'original')
  } finally {
    registrations.delete(id)
    await api.cancel(threadId)
  }
}

const home = mkdtempSync(join(tmpdir(), 'worker-catalog-'))
const repo = join(home, 'repo')
const registry = join(home, 'registry')
let api
try {
  const root = join(home, 'host')
  mkdirSync(root)
  mkdirSync(repo)
  const empty = join(home, 'empty')
  mkdirSync(empty)
  git(repo, empty, 'init', '-b', 'fixture')
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  writeFileSync(join(repo, 'tracked'), 'original')
  git(repo, empty, 'add', '.')
  git(repo, empty, '-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '-m', 'fixture')
  store(registry, 'parent').begin({ cwd: repo, goal: 'verify worker catalog' })
  api = bridge({ root, registry, providers, enabled: () => true, authorize: () => true, grants: () => ({}) })
  let serial = 0
  for (const { instance, driver, models } of desktop) for (const model of models) {
    for (const role of ['test', 'review']) {
      try {
        await check(api, instance, driver, model, role, String(++serial))
        console.log('PASS', instance, model, role)
      } catch (error) {
        console.error('FAIL', instance, model, role, error.message)
        process.exitCode = 1
      }
    }
  }
} finally {
  await api?.close()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
