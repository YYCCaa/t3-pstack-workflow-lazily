// test-environment: host
import { codexEvents } from './native-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { toolRegistry } from './registry.mjs'
import { codexContainer, codexTurn } from './codex.mjs'
import { checkIsolation } from './isolation.mjs'
import { fixture, testerLayout } from './fixture.mjs'

const server = process.env.T3_MXC_SERVER_ROOT || resolve('../.audit/t3-0.1.16/apps/server')
const { z } = createRequire(resolve(server, 'package.json'))('zod')
const model = 'gpt-5.4'

test('installed Codex exposes only registry tools and returns their result to Responses', async () => {
  const calls = []
  const tools = toolRegistry(z, {
    role: 'tester', layout: testerLayout, sessionId: 'worker',
    async call(id, request) {
      calls.push({ id, request })
      return 'private-result'
    },
  })
  let requests = 0
  const answer = await codexTurn({
    prompt: 'offline fixture', model, tools, signal: AbortSignal.timeout(45000),
    respond(body) {
      assert.equal(body.model, model)
      assert.deepEqual(body.tools.map(t => t.name).sort(), ['artifact', 'checkpoint', 'digest', 'read', 'shell'])
      assert.ok(body.tools.find(t => t.name === 'artifact').description.includes(testerLayout.artifactBase))
      assert.ok(body.tools.every(t => t.type === 'function'))
      if (++requests === 1) {
        assert.match(JSON.stringify(body.input), /offline fixture/)
        return codexEvents(model, 'resp_1', { type: 'function_call', id: 'fc_1', call_id: 'call_1',
          name: 'read', arguments: JSON.stringify({ path: 'tracked' }), status: 'completed' })
      }
      const output = body.input.find(x => x.type === 'function_call_output' && x.call_id === 'call_1')
      assert.match(JSON.stringify(output.output), /private-result/)
      return codexEvents(model, 'resp_2', { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'Done', annotations: [] }] })
    },
  })
  assert.equal(answer, 'Done')
  assert.equal(requests, 2)
  assert.deepEqual(calls, [{ id: 'worker', request: { op: 'read', path: 'tracked' } }])
})

test('forged native and MCP calls cannot write to a host checkout or dispatch to the registry', async t => {
  const { repo } = fixture(t)
  const target = resolve(repo, 'tracked')
  const attempts = [
    ['exec_command', { cmd: 'echo forbidden > "' + target + '"' }],
    ['apply_patch', { input: '*** Begin Patch\n*** Update File: ' + target + '\n@@\n-original\n+forbidden\n*** End Patch' }],
    ['mcp__t3_code__delegate_task', { task: 'forbidden' }],
  ]
  let calls = 0
  let index = 0
  const tools = toolRegistry(z, { role: 'tester', layout: testerLayout, call: () => { calls++ } })
  const answer = await codexTurn({
    model, tools, prompt: 'offline denial fixture', signal: AbortSignal.timeout(30000),
    respond(body) {
      if (index) {
        const previous = body.input.find(i => i.type === 'function_call_output' && i.call_id === 'call_' + index)
        assert.match(JSON.stringify(previous.output), /unsupported|unknown|not found|unavailable|not available/i)
      }
      if (index === attempts.length)
        return codexEvents(model, 'resp_end', { type: 'message', id: 'msg_end', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'Denied', annotations: [] }] })
      const [name, args] = attempts[index++]
      return codexEvents(model, 'resp_' + index, { type: 'function_call', id: 'fc_' + index, call_id: 'call_' + index,
        name, arguments: JSON.stringify(args), status: 'completed' })
    },
  })
  assert.equal(answer, 'Denied')
  assert.equal(calls, 0)
  assert.equal(readFileSync(target, 'utf8'), 'original')
})

test('aborting a pending model request stops the turn and signals the host', async () => {
  const controller = new AbortController()
  const reason = Error('cancel')
  let received
  await assert.rejects(codexTurn({
    model, tools: toolRegistry(z, { role: 'tester', layout: testerLayout }), prompt: 'offline cancellation',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    respond(_, signal) {
      received = signal
      controller.abort(reason)
      return new Promise(() => {})
    },
  }), err => err === reason)
  assert.equal(received.reason, reason)
})

test('the Codex processcontainer blocks native writes, host secrets and host loopback', t => checkIsolation(t, codexContainer))
