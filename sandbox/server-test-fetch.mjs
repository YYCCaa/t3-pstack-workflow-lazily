// Loaded only by server-test, before the host captures fetch in nativeProvider.
import { nativeProvider } from './native.mjs'
import { subscriptionProvider } from './subscription.mjs'
import { claudeProvider } from './claude.mjs'
import { modelFixture } from './model-fixture.mjs'

const request = globalThis.fetch
const selection = JSON.parse(process.env.T3_TEST_SELECTION)
const vendors = new Map()
for (const provider of [selection.parent, selection.child]) {
  if (provider.driver === 'codex') vendors.set('https://api.openai.com/v1/responses', provider)
  if (provider.driver === 'antigravity') vendors.set('https://generativelanguage.googleapis.com/v1beta/models/' +
    provider.model + ':streamGenerateContent?alt=sse', provider)
}
let control
let fixture
globalThis.startSandboxFixture = async (cwd, endpoint) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(endpoint)) throw Error('Expected loopback T3')
  fixture = await modelFixture(cwd, selection)
  control = endpoint
  return fixture
}

globalThis.fetch = async (url, init) => {
  if (!fixture || init?.method !== 'POST' || init.redirect !== 'error')
    throw Error('Unexpected test fetch')
  if (url === control) {
    const { name, arguments: args } = JSON.parse(init.body).params
    fixture.mcp.push({ name, args })
    return request(url, init)
  }
  const provider = vendors.get(url)
  if (!provider) throw Error('Unexpected test fetch')
  const { driver, model } = provider
  const headers = new Headers(init.headers)
  const valid = driver === 'codex'
    ? headers.get('authorization') === 'Bearer local-fixture-codex' && JSON.parse(init.body).model === model
    : headers.get('x-goog-api-key') === 'local-fixture-antigravity'
  if (!valid) throw Error('Unexpected test credentials or model')
  return request(fixture.url + '/' + driver, { ...init, headers: { 'Content-Type': 'application/json' } })
}

globalThis.t3SandboxTestProvider = (server, driver) => driver === 'claudeAgent'
  ? claudeProvider(server, { fixture: true })
  : process.env.T3_TEST_DEDICATED === '1' ? subscriptionProvider(server)
    : nativeProvider(server, driver, { apiKey: 'local-fixture-' + driver })
