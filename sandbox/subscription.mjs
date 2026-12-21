import { createRequire } from 'node:module'
import { join } from 'node:path'
import { limit } from './relay.mjs'

// Only the T3 adapter supplies generate. The model never sees a control endpoint or credential.
export function subscriptionProvider(server) {
  const { z } = createRequire(join(server, 'package.json'))('zod')
  const reply = z.object({
    kind: z.enum(['final', 'tool']), text: z.string(), name: z.string(), arguments: z.string(),
  }).strict()
  return ({ role, layout, bind }) => {
    const history = []
    return async ({ prompt, signal, generate }, registry) => {
      if (typeof generate !== 'function') throw Error('No bound T3 subscription')
      const tools = registry(z)
      const instructions = [
        'Respond with exactly one JSON object. Never use native tools or Markdown fences.',
        'For an answer return {"kind":"final","text":"answer","name":"","arguments":""}.',
        'To ask the host for a sandbox operation return {"kind":"tool","text":"","name":"read","arguments":"{\\"path\\":\\"file\\"}"}.',
        'Use checkout-relative paths. Save progress with checkpoint at milestones.',
        role === 'main' ? layout.guidance
          : 'Your role is ' + role + '. Refer blocked operations to the parent.',
        JSON.stringify(tools.map(({ name, description, inputSchema }) =>
          ({ name, description, parameters: inputSchema.toJSONSchema() }))),
      ].join('\n')
      const messages = [...history, { user: prompt }]
      const current = () => { signal.throwIfAborted(); bind() }
      for (let step = 0; step < 128; step++) {
        current()
        const input = instructions + '\n' + JSON.stringify(messages)
        if (Buffer.byteLength(input) > limit) throw Error('Oversized sandbox input')
        const output = reply.parse(await generate(input, signal))
        current()
        if (JSON.stringify(output).length > 128000) throw Error('Oversized sandbox reply')
        if (output.kind === 'final') {
          if (!output.text.trim() || output.name || output.arguments) throw Error('Invalid final answer')
          history.push({ user: prompt }, { assistant: output.text })
          return output.text
        }
        const tool = tools.find(t => t.name === output.name)
        if (!tool || output.text) throw Error('Invalid sandbox operation')
        const args = tool.inputSchema.parse(JSON.parse(output.arguments))
        const result = await tool.invoke(args)
        current()
        messages.push({ request: output, result })
      }
      throw Error('Sandbox turn limit reached')
    }
  }
}
