import { createRequire } from 'node:module'
import { join } from 'node:path'
import { codexTurn } from './codex.mjs'
import { geminiTurn } from './gemini.mjs'
import { limit } from './relay.mjs'

const drivers = new Map([
  ['codex', {
    run: codexTurn, env: 'OPENAI_API_KEY',
    endpoint: () => 'https://api.openai.com/v1/responses',
    headers: key => ({ Authorization: 'Bearer ' + key }),
    body({ model, input, tools, reasoning, include }, instructions, history) {
      return { model, instructions, input: [...history, ...input], tools, reasoning, include,
        stream: true, store: false, parallel_tool_calls: false }
    },
  }],
  ['antigravity', {
    run: geminiTurn, env: 'GEMINI_API_KEY',
    endpoint: model => 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(model) + ':streamGenerateContent?alt=sse',
    headers: key => ({ 'x-goog-api-key': key }),
    body({ contents, generationConfig, tools }, instructions, history) {
      const previous = history.map(({ role, content }) => ({
        role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
      }))
      return { contents: [...previous, ...contents], generationConfig, tools,
        systemInstruction: { parts: [{ text: instructions }] } }
    },
  }],
])

async function readEvents(response, signal) {
  if (response.status !== 200 || response.redirected ||
      !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type'))) {
    await response.body?.cancel()
    throw Error('Model stream unavailable')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    bytes += chunk.byteLength
    if (bytes > limit) throw Error('Oversized model stream')
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
}

// Only the trusted host constructs factories. Tests supply a scripted fetch here.
export function nativeProvider(t3Server, driver, { apiKey, fetch = globalThis.fetch } = {}) {
  const provider = drivers.get(driver)
  if (!provider) throw Error('Unsupported native provider')
  const { z } = createRequire(join(t3Server, 'package.json'))('zod')
  return context => {
    const { model, role, layout } = context
    if (driver !== context.driver) throw Error('Native provider mismatch')
    const key = apiKey ?? process.env[provider.env]
    if (typeof key !== 'string' || !key.trim() || /[\r\n]/.test(key)) throw Error('Missing host API key')
    const instructions = 'Use only the listed sandbox tools and checkout-relative paths. ' +
      'Save progress with checkpoint at milestones. ' +
      (role === 'main'
        ? '\n' + layout.guidance
        : 'Your role is ' + role + '. Refer blocked operations to the parent.')
    const history = []
    return async ({ prompt, signal }, registry) => {
      try {
        const answer = await provider.run({
          model, prompt, signal, tools: registry(z),
          async respond(request, pending) {
            context.bind()
            const body = JSON.stringify(provider.body(request, instructions, history))
            if (Buffer.byteLength(body) > limit) throw Error('Oversized model request')
            const response = await fetch(provider.endpoint(model), {
              method: 'POST', redirect: 'error', signal: pending, body,
              headers: { ...provider.headers(key), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
            })
            const events = await readEvents(response, pending)
            context.bind()
            if (events.includes(key)) throw Error('Invalid model stream')
            return events
          },
        })
        signal.throwIfAborted()
        context.bind()
        if (!answer || answer.includes(key)) throw Error('Invalid model answer')
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: answer })
        return answer
      } catch {
        if (signal.aborted) throw new DOMException('Protected turn cancelled', 'AbortError')
        throw Error('Protected model turn failed')
      }
    }
  }
}
