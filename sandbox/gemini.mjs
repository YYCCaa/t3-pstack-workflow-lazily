import { join } from 'node:path'
import { privateTurn, providerContainer } from './provider-container.mjs'
import { frames, limit, send } from './relay.mjs'

const agy = join(process.env.LOCALAPPDATA, 'agy/bin/agy.exe')
const models = new Map([
  ['gemini-3.1-pro-preview', 'gemini-3.1-pro-low'],
  ['gemini-4-neon', 'gemini-4-neon-high'],
])

export function geminiContainer(home) {
  return providerContainer(home, agy, 'gemini-relay.mjs')
}

function parseResponse(sse, model) {
  if (typeof sse !== 'string' || Buffer.byteLength(sse) > limit) throw Error('Invalid Gemini stream')
  const parts = []
  let finished = false
  for (const event of sse.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
    if (!data) continue
    const { candidates, modelVersion } = JSON.parse(data)
    if (modelVersion !== undefined && modelVersion !== model) throw Error('Gemini model changed')
    if (!candidates?.length) continue
    if (finished || candidates.length !== 1) throw Error('Unexpected Gemini candidates')
    const { content, finishReason } = candidates[0]
    for (const part of content?.parts ?? []) {
      if (typeof part.text !== 'string' && !part.functionCall) throw Error('Unexpected Gemini part')
      parts.push(part)
    }
    if (finishReason && finishReason !== 'STOP') throw Error('Gemini generation failed')
    finished = finishReason === 'STOP'
  }
  if (!finished || !parts.length) throw Error('Incomplete Gemini response')
  return parts
}

async function generate({ contents, generationConfig }, { model, tools, respond }, signal) {
  const registry = new Map(tools.map(tool => [tool.name, tool]))
  const functionDeclarations = tools.map(({ name, description, inputSchema }) =>
    ({ name, description, parametersJsonSchema: inputSchema.toJSONSchema() }))
  const request = {
    model, contents, generationConfig, tools: [{ functionDeclarations }],
    systemInstruction: { parts: [{ text: 'Use only the listed sandbox tools. Use checkout-relative paths.' }] },
  }
  for (;;) {
    signal.throwIfAborted()
    if (Buffer.byteLength(JSON.stringify(request)) > limit) throw Error('Oversized Gemini request')
    const sse = await respond(request, signal)
    signal.throwIfAborted()
    const parts = parseResponse(sse, model)
    const calls = parts.filter(part => part.functionCall).map(part => part.functionCall)
    if (!calls.length) {
      // Only plain answer text reaches agy. Its built-in tools never receive a model call.
      const text = parts.filter(part => !part.thought).map(part => part.text).join('')
      if (!text) throw Error('Missing Gemini answer')
      const candidate = { index: 0, content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }
      return 'data: ' + JSON.stringify({ candidates: [candidate] }) + '\n\n'
    }
    if (calls.some(call => !registry.has(call.name))) throw Error('Denied Gemini tool')
    const results = []
    for (const { id, name, args } of calls) {
      signal.throwIfAborted()
      const { content, isError } = await registry.get(name).invoke(args)
      const response = { [isError ? 'error' : 'output']: content.map(item => item.text).join('\n') }
      results.push({ functionResponse: { id, name, response } })
    }
    request.contents = [...request.contents, { role: 'model', parts }, { role: 'user', parts: results }]
  }
}

async function run(input, output, options, signal, home) {
  const { model, prompt } = options
  const modelId = models.get(model)
  const rpc = message => send(input, { rpc: { jsonrpc: '2.0', ...message } })
  const call = (id, method, params) => rpc({ id, method, params })
  await call(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  let sessionId
  let answer = ''
  let pending = 1
  let answered = false
  for await (const frame of frames(output)) {
    signal.throwIfAborted()
    if (frame.request) {
      if (pending !== 5 || answered || frame.path !== model) throw Error('Unexpected Gemini model request')
      const sse = await generate(frame.request, options, signal)
      signal.throwIfAborted()
      await send(input, { sse })
      answered = true
      continue
    }
    const { method, id, params, result, error } = frame.rpc
    if (method) {
      if (id !== undefined) {
        await rpc({ id, error: { code: -32601, message: 'Denied' } })
      } else if (method === 'session/update' && params.sessionId === sessionId &&
        params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type === 'text') {
        answer += params.update.content.text
      }
      continue
    }
    if (error || id !== pending) throw Error('Gemini ACP request failed')
    pending++
    if (id === 1) {
      if (result.protocolVersion !== 1) throw Error('Unsupported ACP version')
      await call(2, 'authenticate', { methodId: 'gemini-api-key' })
    } else if (id === 2) {
      await call(3, 'session/new', { cwd: home, mcpServers: [] })
    } else if (id === 3) {
      sessionId = result.sessionId
      if (!sessionId || !result.models.availableModels.some(m => m.modelId === modelId))
        throw Error('Gemini model unavailable')
      await call(4, 'session/set_model', { sessionId, modelId })
    } else if (id === 4) {
      await call(5, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] })
    } else {
      if (!answered || result.stopReason !== 'end_turn') throw Error('Gemini turn failed')
      return answer
    }
  }
  throw Error('Gemini relay closed')
}

export async function geminiTurn(options) {
  if (!models.has(options.model)) throw Error('Unsupported Gemini model')
  return privateTurn('gemini', geminiContainer, run, options)
}
