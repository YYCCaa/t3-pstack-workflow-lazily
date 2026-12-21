import { spawn as spawnChild } from 'node:child_process'
import { join } from 'node:path'
import { privateTurn, providerContainer } from './provider-container.mjs'
import { frames, send } from './relay.mjs'
import { args } from './codex-wire.mjs'

const codex = join(process.env.APPDATA, 'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe')
const initialize = { id: 1, method: 'initialize', params: {
  clientInfo: { name: 'protected', version: '1' }, capabilities: { experimentalApi: true },
} }

export function codexContainer(home) {
  const request = providerContainer(home, codex, 'codex-relay.mjs', [join(import.meta.dirname, 'codex-wire.mjs')])
  request.environment.CODEX_HOME = home
  return request
}

async function initializeDatabase({ workingDirectory: cwd, environment: env }, signal) {
  // SQLite migration 23 needs the host. No turn, user input or inherited config here.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  deadline.throwIfAborted()
  const child = spawnChild(codex, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const closed = new Promise(resolve => child.once('close', resolve))
  const kill = () => {
    child.kill()
    child.stdout.destroy()
  }
  deadline.addEventListener('abort', kill, { once: true })
  child.once('error', kill)
  child.stdin.once('error', kill)
  try {
    await send(child.stdin, initialize)
    let initialized = false
    for await (const reply of frames(child.stdout)) {
      if (initialized || reply.id !== initialize.id || reply.method) continue
      if (reply.error || reply.result?.codexHome !== cwd) throw Error('Private Codex initialization failed')
      initialized = true
      child.stdin.end()
    }
    if (!initialized || await closed !== 0) throw Error('Private Codex initialization failed')
  } finally {
    deadline.removeEventListener('abort', kill)
    kill()
    await closed
    deadline.throwIfAborted()
  }
}

async function run(input, output, { prompt, model, tools, respond }, signal) {
  const registry = new Map(tools.map(tool => [tool.name, tool]))
  const dynamicTools = tools.map(({ name, description, inputSchema }) =>
    ({ name, description, inputSchema: inputSchema.toJSONSchema() }))
  const rpc = message => send(input, { rpc: message })
  await rpc(initialize)
  let threadId
  let answer = ''
  for await (const frame of frames(output)) {
    signal.throwIfAborted()
    if (frame.request) {
      if (frame.request.model !== model) throw Error('Codex model changed')
      // Codex 0.178 advertises Plan-mode questions even outside Plan mode.
      const offered = frame.request.tools.filter(t => !(t.type === 'namespace' && t.name === 'message_user'))
      if (offered.length !== registry.size || new Set(offered.map(t => t.name)).size !== registry.size ||
        offered.some(t => t.type !== 'function' || !registry.has(t.name))) throw Error('Unexpected Codex tools')
      const sse = await respond({ ...frame.request, tools: offered }, signal)
      signal.throwIfAborted()
      if (typeof sse !== 'string') throw Error('Expected Responses event stream')
      await send(input, { sse })
      continue
    }
    const { method, params, result, error, id } = frame.rpc
    if (error) throw Error('Codex RPC failed: ' + error.message)
    if (method && id !== undefined) {
      const tool = method === 'item/tool/call' && threadId && params.threadId === threadId && registry.get(params.tool)
      if (!tool) {
        await rpc({ id, error: { code: -32601, message: 'Denied' } })
        continue
      }
      const { content, isError } = await tool.invoke(params.arguments)
      signal.throwIfAborted()
      await rpc({ id, result: { success: !isError, contentItems: content.map(({ text }) => ({ type: 'inputText', text })) } })
    } else if (id === 1) {
      await rpc({ method: 'initialized' })
      await rpc({ id: 2, method: 'thread/start', params: {
        model, modelProvider: 'private', ephemeral: true, environments: [], dynamicTools,
        approvalPolicy: 'never', sandbox: 'read-only',
      } })
    } else if (id === 2) {
      threadId = result.thread.id
      await rpc({ id: 3, method: 'turn/start', params: {
        threadId, input: [{ type: 'text', text: prompt, text_elements: [] }],
      } })
    } else if (method === 'item/completed' && params.item.type === 'agentMessage') {
      answer = params.item.text
    } else if (method === 'turn/completed') {
      if (params.turn.status !== 'completed') throw Error('Codex turn failed: ' + params.turn.error?.message)
      return answer
    }
  }
  throw Error('Codex relay closed')
}

export function codexTurn(options) {
  return privateTurn('codex', codexContainer, run, options, initializeDatabase)
}
