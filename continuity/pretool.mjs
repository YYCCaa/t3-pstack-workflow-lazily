import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function pretool(provider, body) {
  try {
    const input = JSON.parse(body)
    const { identifyTool } = await import('./t3.mjs')
    const { thread, nested, mismatch } = identifyTool(input)
    if (thread) {
      const { assigned, session, registerDesktopWorker } = await import('./continuity.mjs')
      const s = session(thread)
      const task = s.read()
      const delegation = mismatch && task?.kind === 'worker' ? { unknown: true } : assigned(thread)
      if (delegation || task) {
        if (delegation?.automatic && delegation.task && !task?.sandbox) {
          if (mismatch || (nested && !task)) throw Error('Unverified T3 worker session')
          registerDesktopWorker(s, delegation)
        }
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
