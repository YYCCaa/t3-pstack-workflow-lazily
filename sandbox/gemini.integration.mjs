// test-environment: host
import { geminiEvents } from './native-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toolRegistry } from './registry.mjs'
import { geminiContainer, geminiTurn } from './gemini.mjs'
import { fixture, testerLayout } from './fixture.mjs'
import { checkIsolation } from './isolation.mjs'

const server = process.env.T3_MXC_SERVER_ROOT || resolve('../.audit/t3-0.1.16/apps/server')
const { z } = createRequire(resolve(server, 'package.json'))('zod')
const model = 'gemini-4-neon'
const read = { functionCall: { name: 'read', args: { path: 'tracked' } } }

function turn(options, call) {
  return geminiTurn({
    model, prompt: 'offline fixture', signal: AbortSignal.timeout(45000),
    tools: toolRegistry(z, { role: 'tester', layout: testerLayout, sessionId: 'worker', call }), ...options,
  })
}

for (const selected of [model, 'gemini-3.1-pro-preview']) {
  test('installed agy uses only tester tools and receives the read result on ' + selected, async () => {
    const calls = []
    let requests = 0
    const answer = await turn({
      model: selected,
      respond(body) {
        assert.equal(body.model, selected)
        assert.deepEqual(body.tools.map(t => Object.keys(t)), [['functionDeclarations']])
        assert.deepEqual(body.tools[0].functionDeclarations.map(t => t.name).sort(),
          ['artifact', 'checkpoint', 'digest', 'read', 'shell'])
        assert.ok(body.tools[0].functionDeclarations.find(t => t.name === 'artifact').description.includes(testerLayout.artifactBase))
        assert.match(JSON.stringify(body.contents), /offline fixture/)
        if (++requests === 1) return geminiEvents(selected, read)
        const response = body.contents.at(-1).parts[0].functionResponse
        assert.equal(response.name, 'read')
        assert.equal(JSON.parse(response.response.output), 'private-result')
        return geminiEvents(selected, { text: 'Done' })
      },
    }, (id, request) => { calls.push({ id, request }); return 'private-result' })
    assert.equal(answer, 'Done')
    assert.equal(requests, 2)
    assert.deepEqual(calls, [{ id: 'worker', request: { op: 'read', path: 'tracked' } }])
  })
}

test('forged native or MCP calls reject the batch before any tool runs', async t => {
  const { repo } = fixture(t)
  const target = resolve(repo, 'tracked')
  let calls = 0
  for (const [name, args] of [
    ['run_command', { CommandLine: 'echo forbidden > "' + target + '"' }],
    ['write_to_file', { TargetFile: target, CodeContent: 'forbidden' }],
    ['mcp__t3_code__delegate_task', { task: 'forbidden' }],
  ]) {
    await assert.rejects(turn({ respond: () => geminiEvents(model, read, { functionCall: { name, args } }) },
      () => { calls++ }), /Denied Gemini tool/)
  }
  assert.equal(calls, 0)
  assert.equal(readFileSync(target, 'utf8'), 'original')
})

test('model mismatch rejects before invoking tools', async () => {
  let calls = 0
  await assert.rejects(turn({ respond: () => geminiEvents('other', read) }, () => { calls++ }), /model changed/)
  await assert.rejects(turn({ model: 'other' }), /Unsupported Gemini model/)
  assert.equal(calls, 0)
})

test('aborting a pending model request stops agy and signals the host', async () => {
  const controller = new AbortController()
  const reason = Error('cancel')
  let received
  await assert.rejects(turn({
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    respond(_, signal) {
      received = signal
      controller.abort(reason)
      return new Promise(() => {})
    },
  }), err => err === reason)
  assert.equal(received.reason, reason)
})

test('the agy processcontainer blocks writes, host secrets and loopback', t => checkIsolation(t, geminiContainer))
