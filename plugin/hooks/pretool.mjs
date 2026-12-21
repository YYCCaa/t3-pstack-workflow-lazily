import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function pretool(provider, body) {
  try {
    const input = JSON.parse(body)
    const { identifyTool } = await import('./t3.mjs')
    const { thread, nested, mismatch } = identifyTool(input)
    if (thread) {
      const { assigned, session, desktopEnabled } = await import('./continuity.mjs')
      const s = session(thread)
      const task = s.read()
      if (process.env.T3CODE_THREAD_ID && (input.session_id || input.conversationId)) {
        const native = identifyTool(input, null).thread
        if (native && native !== thread && (task?.kind === 'main' || session(native).read()?.kind === 'main'))
          throw Error('Unverified T3 main session')
      }
      const delegation = assigned(thread)
      if (desktopEnabled && !task && !delegation) {
        const { checkDelegation, delegationInput } = await import('./guard.mjs')
        const request = delegationInput(input.tool_name ?? input.toolCall?.name,
          input.tool_input ?? input.toolCall?.args ?? {})
        if (request && !request.target?.environmentId) {
          if (nested || mismatch) throw Error('Unverified T3 parent')
          checkDelegation(request)
        }
      }
      if (delegation || task) {
        if (mismatch && task?.kind === 'main') throw Error('Unverified T3 main session')
        if ((nested || mismatch) && (task?.kind === 'worker' || delegation && !delegation.takeover))
          throw Error('Worker revoked or unverified T3 worker session')
        const { guard } = await import('./guard.mjs')
        guard(s, input, undefined, { assigned: delegation, nested })
      }
    }
    return {}
  } catch (error) {
    const reason =
      'Poteto safety check. ' + (error instanceof SyntaxError ? 'Invalid hook payload' : error.message)
    if (provider === 'antigravity') return { decision: 'deny', reason }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let body = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) if (body.length <= 8_000_000) body += chunk
  console.log(JSON.stringify(await pretool(process.argv[2], body.length > 8_000_000 ? '' : body)))
}
