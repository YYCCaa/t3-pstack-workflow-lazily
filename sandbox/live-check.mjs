import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir, tmpdir } from 'node:os'
import { claudeProvider } from './claude.mjs'
import { subscriptionProvider } from './subscription.mjs'

const root = process.env.T3CODE_HOME
const server = process.env.T3_MXC_SERVER_ROOT
const report = join(root, 'probe.jsonl')
const gate = join(root, 'start-probe')
const prompt = 'Subscription connectivity test. Reply with exactly MXC_OK as the answer. Do not use any tools.'
const record = result => appendFileSync(report, JSON.stringify({ time: new Date(), ...result }) + '\n')
async function claude(model) {
  const resolve = createRequire(join(server, 'package.json')).resolve
  const { query } = await import(pathToFileURL(resolve('@anthropic-ai/claude-agent-sdk')))
  const factory = await claudeProvider(server)
  const options = factory({ model, role: 'tester' })({
    cwd: mkdtempSync(join(tmpdir(), 't3-probe-')), env: process.env,
    pathToClaudeCodeExecutable: join(homedir(), '.local/bin/claude.exe'),
  }, () => [])
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 80000)
  try {
    const response = query({ prompt, options: { ...options, maxTurns: 1, persistSession: false, abortController: controller } })
    let selected
    for await (const event of response) {
      if (event.type === 'system' && event.subtype === 'init') selected = event.model
      if (event.type !== 'result') continue
      if (event.is_error || event.subtype !== 'success') throw Error('Claude request failed')
      if (selected !== model && selected !== model + '[1m]') throw Error('Claude model changed')
      return event.result
    }
    throw Error('Incomplete Claude turn')
  } finally { clearTimeout(timer) }
}
const methods = { codex: 'chatgpt', antigravity: 'oauth-personal', claudeAgent: 'Claude Max' }
async function run(inspect, id) {
  const { snapshot } = await inspect(id)
  if (snapshot.auth.status !== 'authenticated' || snapshot.auth.type !== methods[id]) {
    record({ id, error: 'Sign-in missing' })
    return
  }
  const names = snapshot.models.filter(m => !m.isCustom).map(m => m.slug)
  if (!names.length) throw Error('Empty catalog')
  let failures = 0
  for (const model of names) {
    if (process.env.T3_PROBE_MODELS && !process.env.T3_PROBE_MODELS.split(',').includes(model)) continue
    try {
      const { sandboxGenerate, snapshot: current } = await inspect(id)
      if (current.auth.status !== 'authenticated' || current.auth.type !== methods[id]) throw Error('Sign-in changed')
      const signal = AbortSignal.timeout(80000)
      const text = id === 'claudeAgent' ? await claude(model) :
        await subscriptionProvider(server)({ role: 'tester', bind() {} })({
          prompt, signal, generate: (input, abort) => sandboxGenerate({ instanceId: id, model }, input, abort),
        }, () => [])
      if (text.trim() !== 'MXC_OK') throw Error('Unexpected answer')
      record({ id, model, ok: true })
      failures = 0
    } catch (err) {
      const detail = String(err.detail || err.message || '').replaceAll(/[\r\n]+/g, ' ')
      const safe = detail.replace(/(bearer|token|secret|https?:|authorization|api.key|@).*/i, '[redacted]').slice(0, 240)
      record({ id, model, ok: false, error: safe })
      if (++failures === 2 || /quota|rate limit/i.test(detail)) break
    }
  }
}
let started = false
globalThis.t3RunSubscriptionProbe = async inspect => {
  if (started) return
  started = true
  writeFileSync(report, '', { flag: 'wx' })
  for (let i = 0; i < 180 && !existsSync(gate); i++) await delay(1000)
  if (!existsSync(gate)) return
  await Promise.all(Object.keys(methods).map(id => run(inspect, id).catch(() => record({ id, error: 'Catalog failed' }))))
  record({ done: true })
}
