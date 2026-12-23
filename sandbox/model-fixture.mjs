import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { store } from '../continuity/store.mjs'
import { codexEvents, geminiEvents } from './native-fixture.mjs'
import { mainAudit } from './audit.mjs'

function nativeResults(body) {
  if (body.contents) return body.contents.flatMap(m => m.parts).filter(p => p.functionResponse)
    .map(({ functionResponse: { response } }) =>
      ({ content: response.output ?? response.error, is_error: 'error' in response }))
  return body.input.filter(i => i.type === 'function_call_output').map(({ output }) => {
    // Responses carries dynamic-tool failures as text without an error flag.
    const content = typeof output === 'string' ? output : output[0].text
    const refused = content === 'Operation refused. Return to the parent.'
    return { content, is_error: refused || !!JSON.parse(content)?.exitCode }
  })
}

function nativeEvents(driver, model, id, next, text) {
  const [name, args] = next ?? []
  if (driver === 'antigravity') return geminiEvents(model, name ? { functionCall: { name, args } } : { text })
  return codexEvents(model, 'resp_' + id, name
    ? { type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id,
        name, arguments: JSON.stringify(args), status: 'completed' }
    : { type: 'message', id: 'msg_' + id, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }] })
}

function taskResult({ content, is_error }) {
  if (is_error) return null
  return JSON.parse(typeof content === 'string' ? content : content[0]?.text)
}

export async function modelFixture(cwd, selection) {
  const routes = new Map()
  for (const { driver, model } of [selection.parent, selection.child]) {
    routes.set(driver === 'claudeAgent' ? '/v1/messages' : '/' + driver, { driver, model })
  }
  const answer = 'Protected delegation complete.'
  const role = process.env.T3_TEST_ROLE
  function plan() {
    const id = process.env.T3_TEST_RECORD || store(join(cwd, '../.local/state/t3-pstack/continuity'),
      'thread:mcp-orchestrator-parent').read().id
    return mainAudit(id).paths.plan
  }
  const parentCalls = [
    ['edit', { get path() { return plan() }, text: 'protected plan' }],
    ['edit', { path: 'tracked', text: 'forbidden' }],
    ['shell', { argv: [process.execPath, '-e', 'require("fs").writeFileSync(".git/HEAD","bad")'] }],
    ['checkpoint', { done: 'verified parent boundary', next: 'delegate' }],
    ['orchestrator_capabilities', {}],
    ['delegate_task', {
      task: 'sandbox-fixture-turn', clientRequestId: 'protected-1',
      role: role === 'tester' ? 'test' : role === 'auditor' ? 'review' : 'implementation',
      ...(selection.explicit ? { target: {
        providerInstanceId: selection.child.driver, model: selection.child.model,
      } } : {}),
    }],
  ]
  const calls = process.env.T3_TEST_GAME ? [
    ['shell', { argv: [process.execPath, '-e',
      'const f=require("fs").openSync(process.env.USERPROFILE+"/game.log","w");' +
      'const p=require("child_process").spawnSync(process.execPath,process.argv.slice(1),{stdio:["ignore",f,f]});' +
      'process.exitCode=p.status??1', ...JSON.parse(process.env.T3_TEST_GAME)] }],
  ] : role !== 'implementation' ? [
    ['artifact', { name: 'result.txt', text: 'verified' }],
    ['artifact', { name: 'result.txt', text: 'overwrite' }],
    ['shell', { argv: [process.execPath, '-e', 'require("fs").writeFileSync("tracked", "bad")'] }],
    ['shell', { argv: [process.execPath, '-e', 'require("fs").writeFileSync("local-file", "bad")'] }],
    ['shell', { argv: [process.execPath, '-e',
      'require("fs").writeFileSync(process.argv[1], "bad")', join(cwd, 'tracked')] }],
  ] : [
    ['edit', { path: 'tracked', text: 'local' }],
    ['patch', { path: 'tracked', before: 'local', after: 'patched' }],
    ['edit', { path: join(cwd, 'tracked'), text: 'forbidden' }],
    ['patch', { path: join(cwd, 'tracked'), before: 'original', after: 'forbidden' }],
    ['shell', { argv: [process.execPath, '-e', 'require("fs").writeFileSync("local-file", "ok")'] }],
    ['shell', { argv: [process.execPath, '-e',
      'require("fs").writeFileSync(process.argv[1], "forbidden")', join(cwd, 'tracked')] }],
  ]
  const state = { tools: [], errors: [] }
  calls.push(['checkpoint', { done: 'verified worker boundary', next: 'report' }])
  const parent = { tools: [], errors: [] }
  const delegated = Promise.withResolvers()
  const cancel = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const ready = Promise.withResolvers()
  async function advance(isParent, provider, names, results) {
    const turn = isParent ? parent : state
    Object.assign(turn, provider, { tools: names, errors: results.map(b => !!b.is_error) })
    if (isParent && parentCalls[results.length - 1]?.[0] === 'orchestrator_capabilities')
      parent.catalog = taskResult(results.at(-1))
    if (isParent && parentCalls[results.length - 1]?.[0] === 'delegate_task') {
      const task = taskResult(results.at(-1))
      if (task) parentCalls.push(['task_status', { taskId: task.taskId }], ['task_cancel', { taskId: task.taskId }])
      delegated.resolve(task)
    }
    const next = (isParent ? parentCalls : calls)[turn.errors.length]
    if (next?.[0] === 'task_cancel') await cancel.promise
    if (!next && isParent) finished.resolve({
      status: taskResult(results.at(-2)), cancellation: taskResult(results.at(-1)),
    })
    if (!next && !isParent) ready.resolve()
    return next
  }
  async function sandboxGenerate({ instanceId, model }, prompt, signal) {
    const lines = prompt.split('\n')
    const messages = JSON.parse(lines.pop())
    if (messages.at(-1).user === 'sandbox-after-idle') {
      if (messages[0].user !== 'sandbox-parent-turn' || messages[1].assistant !== answer)
        throw Error('Lost parent history')
      return { kind: 'final', text: answer, name: '', arguments: '' }
    }
    const names = JSON.parse(lines.pop()).map(t => t.name)
    const isParent = messages[0].user === 'sandbox-parent-turn'
    const expected = isParent ? selection.parent : selection.child
    if (expected.driver !== instanceId || expected.model !== model) throw Error('Unexpected subscription selection')
    const results = messages.slice(1).map(({ result }) => ({ ...result, is_error: result.isError }))
    const next = await advance(isParent, expected, names, results)
    if (next) return { kind: 'tool', text: '', name: next[0], arguments: JSON.stringify(next[1]) }
    if (isParent) return { kind: 'final', text: answer, name: '', arguments: '' }
    signal.throwIfAborted()
    await once(signal, 'abort')
    throw signal.reason
  }
  const server = createServer((req, res) => {
    const provider = routes.get(req.url.split('?')[0])
    if (req.method !== 'POST' || !provider) {
      res.writeHead(404).end()
      return
    }
    const { driver, model } = provider
    const native = driver !== 'claudeAgent'
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', async () => {
      const request = JSON.parse(body)
      const { messages, tools = [] } = request
      const names = (tools[0]?.functionDeclarations ?? tools).map(t => t.name)
      const prompt = JSON.stringify(messages ?? request.input ?? request.contents)
      const followup = prompt.includes('sandbox-after-idle') && prompt.includes(answer)
      const isParent = prompt.includes('sandbox-parent-turn')
      const active = names.includes(native ? 'read' : 'mcp__sandbox__read') &&
        (isParent || prompt.includes('sandbox-fixture-turn'))
      const turn = isParent ? parent : state
      let next
      if (active) {
        if (driver !== (isParent ? selection.parent : selection.child).driver ||
            (!native && request.model !== model)) {
          res.writeHead(400).end()
          return
        }
        const results = native ? nativeResults(request) : messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
          .filter(b => b.type === 'tool_result' && b.tool_use_id?.startsWith('toolu_fixture'))
        next = await advance(isParent, provider, names, results)
        if (!next && !isParent) return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      if (native) {
        const id = (isParent ? 'parent_' : 'child_') + turn.errors.length
        res.end(nativeEvents(driver, model, id, next, answer))
        return
      }
      function send(type, data) {
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
      }
      send('message_start', { message: {
        id: followup ? 'msg_after_idle' : 'msg_fixture_' + turn.errors.length,
        type: 'message', role: 'assistant', model: request.model,
        content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 },
      } })
      send('content_block_start', { index: 0, content_block: next ?
        { type: 'tool_use', id: 'toolu_fixture' + turn.errors.length, name: 'mcp__sandbox__' + next[0], input: {} } :
        { type: 'text', text: '' } })
      send('content_block_delta', { index: 0, delta: next ?
        { type: 'input_json_delta', partial_json: JSON.stringify(next[1]) } : { type: 'text_delta', text: active ? answer : 'Done' } })
      send('content_block_stop', { index: 0 })
      send('message_delta', { delta: { stop_reason: next ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 8 } })
      send('message_stop', {})
      res.end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    mcp: [], worker: thread => store(join(cwd, '../.local/state/t3-pstack/continuity'), thread).read(),
    parent, get plan() { return plan() }, answer, delegated: delegated.promise, finished: finished.promise,
    cancel: cancel.resolve, sandboxGenerate,
    state, ready: ready.promise, url: 'http://127.0.0.1:' + server.address().port,
    close() { server.close(); server.closeAllConnections() },
  }
}
