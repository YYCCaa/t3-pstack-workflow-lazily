import { mainSession } from './main.mjs'
import { store, sameCheckout } from '../continuity/store.mjs'
import { execFileSync } from 'node:child_process'
import { gitExe } from './worktree.mjs'
import { host } from './host.mjs'
import { toolRegistry } from './registry.mjs'

const roles = new Map([['implementation', 'implementation'], ['review', 'auditor'], ['reviewer', 'auditor'],
  ['auditor', 'auditor'], ['test', 'tester'], ['tester', 'tester']])
const native = driver => driver === 'codex' || driver === 'antigravity'

function localControl(mcpServers) {
  if (mcpServers === undefined) return
  if (!mcpServers || typeof mcpServers !== 'object' || Array.isArray(mcpServers)) throw Error('Invalid MCP servers')
  const server = mcpServers['t3-code']
  if (server === undefined) return
  const authorization = server?.headers?.Authorization
  const url = URL.parse(server?.url)
  if (server?.type !== 'http' || !url || url.protocol !== 'http:' || url.username || url.password ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      typeof authorization !== 'string' || !authorization.trim() || /[\r\n]/.test(authorization))
    throw Error('Invalid T3 control server')
  return { 't3-code': { type: 'http', url: url.href, headers: { Authorization: authorization } } }
}

// Called by the server at bootstrap. Providers are host-installed, tool-only session factories.
export function bridge(config) {
  const sessions = new Map()
  const protectedMains = new Set()
  const retired = new Set()
  function requireProvider(instanceId, model) {
    const provider = config.providers.get(instanceId)
    if (config.enabled() !== true || typeof instanceId !== 'string' || !instanceId.trim() ||
        typeof model !== 'string' || !model.trim() || !provider?.driver ||
        typeof provider.factory !== 'function' || provider.verified?.(model) !== true)
      throw Error('Provider lacks an enrolled MXC tool adapter')
    return provider
  }
  function verify(entry) {
    const provider = requireProvider(entry.instanceId, entry.model)
    if (provider.driver !== entry.driver || (entry.factory && provider.factory !== entry.factory))
      throw Error('Provider binding changed')
  }
  const service = host({
    ...config,
    authorize(thread, parentId, id, child, bound, assignment) {
      verify(assignment)
      const worker = sessions.get(child)
      if (worker) verify(worker)
      const parent = sessions.get(thread)
      if (protectedMains.has(thread) && (!parent?.session || parent.providerSessionId !== assignment.parentSessionId))
        throw Error('Parent authority revoked')
      if (parent) verify(parent)
      return config.authorize(thread, parentId, id, child, bound)
    },
  })
  const records = thread => store(config.registry, thread).read()
  function managed(thread) {
    if (config.dedicated) return true
    const record = records(thread)
    return protectedMains.has(thread) || (!!record && (config.enabled() === true || !!record.sandbox))
  }
  async function reserve({ parentThread, commandId, requestId, role, goal, instanceId, model, isolation }) {
    const parent = records(parentThread)
    if (!managed(parentThread)) return false
    if (config.dedicated && !sessions.get(parentThread)?.session)
      throw Error('No protected parent session')
    const { driver, factory } = requireProvider(instanceId, model)
    if (!roles.has(role) || isolation !== 'worktree' || !requestId) throw Error('Unsupported protected dispatch')
    const childThread = 'thread:delegated-task:' + encodeURIComponent(commandId)
    const assignmentId = 'node:delegated-task:' + encodeURIComponent(commandId)
    const prev = service.read(assignmentId)
    const previous = prev ? prev.previous : config.replacement?.(parentThread, requestId)
    const prior = previous && service.read(previous)
    if (previous && !prior) throw Error('Unknown preserved assignment')
    const base = prev?.base ?? prior?.expectedTip ?? execFileSync(gitExe, ['rev-parse', '--verify', 'HEAD^{commit}'], {
      cwd: parent.cwd, windowsHide: true, encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
    }).trim()
    const grants = config.grants(parentThread, roles.get(role), base)
    const session = await service.dispatch({
      parentThread, parentId: parent.id, assignmentId, childThread, base,
      parentSessionId: sessions.get(parentThread)?.providerSessionId,
      tools: grants.tools, evidence: grants.evidence,
      canDelegate: grants.canDelegate, instanceId, model, driver, isolation,
    }, { clientRequestId: requestId, role: roles.get(role), goal, previous })
    if (!sessions.has(childThread)) sessions.set(childThread, { instanceId, model, driver, factory, session })
    return true
  }
  function needsMain(thread) {
    return config.dedicated || protectedMains.has(thread) || (config.enabled() === true && records(thread)?.kind === 'main')
  }
  async function prepare(input, existing) {
    const { threadId: thread, modelSelection, providerSessionId } = input
    if (retired.has(providerSessionId)) throw Error('Retired provider session')
    if (sessions.has(thread)) {
      const entry = sessions.get(thread)
      if (existing && !entry.options) throw Error('Protected sessions require a fresh adapter')
      checkSelection(input, entry)
      return
    }
    if (!needsMain(thread)) return
    protectedMains.add(thread)
    if (existing || input.resumeFromSession || input.initialNativeThreadId || !providerSessionId)
      throw Error('Protected main requires a fresh enrolled session')
    const { instanceId, model } = modelSelection
    const { driver, factory } = requireProvider(instanceId, model)
    const controller = new AbortController()
    const entry = { controller, instanceId, model, driver, factory, providerSessionId }
    checkSelection(input, entry)
    let created
    let record = records(thread)
    if (!record && config.dedicated && !service.protectedThread(thread)) {
      const cwd = input.runtimePolicy.cwd
      const goal = config.userTask(thread, cwd)
      if (!goal) throw Error('Expected a local user task in a registered project')
      created = store(config.registry, thread)
      record = created.begin({ goal, cwd })
    }
    if (record?.kind !== 'main' || !sameCheckout(input.runtimePolicy.cwd, record.cwd))
      throw Error('Protected main requires a fresh enrolled session')
    sessions.set(thread, entry)
    try {
      entry.session = await mainSession({
        ...config,
        authorizeMain(thread, id) {
          verify(entry)
          return config.authorizeMain(thread, id)
        },
      }, thread, record, controller.signal)
      entry.watch = setInterval(() => {
        try { entry.session.bind() } catch { void cancel(thread) }
      }, 500).unref()
    } catch (err) {
      if (sessions.get(thread) === entry) sessions.delete(thread)
      try { created?.finish(record.id) } catch (cleanupError) { err.cleanupError = cleanupError }
      throw err
    }
  }
  function guard(thread, id) {
    const bound = sessions.get(thread)
    return currentThread => {
      const path = workspace(currentThread)
      if (bound || path) {
        if (!bound || currentThread !== thread || sessions.get(thread) !== bound || bound.providerSessionId !== id)
          throw Error('Protected runtime changed')
        bound.session.bind()
      }
    }
  }
  function workspace(thread) {
    const binding = sessions.get(thread)
    if (!binding) {
      if (needsMain(thread)) throw Error('Protected main missing binding')
      if (records(thread)?.sandbox || service.protectedThread(thread) ||
          (config.enabled() === true && thread.startsWith('thread:delegated-task:')))
        throw Error('Missing protected binding')
      return
    }
    if (binding.controller) {
      if (!binding.session) throw Error('Main enrollment pending')
      binding.session.bind()
      return { worktreePath: binding.session.cwd, branch: null, main: true }
    }
    verify(binding)
    return binding.session.workspace()
  }
  function checkSelection(input, entry) {
    verify(entry)
    if (typeof input.providerSessionId !== 'string' || !input.providerSessionId.trim() ||
        (input.expectedDriver !== undefined && input.expectedDriver !== entry.driver) ||
        entry.instanceId !== input.modelSelection.instanceId || entry.model !== input.modelSelection.model ||
        [...sessions.values()].some(e => e !== entry && e.providerSessionId === input.providerSessionId) ||
        (entry.providerSessionId && input.providerSessionId !== entry.providerSessionId))
      throw Error('Provider binding changed')
  }
  function adapter(input, fallback) {
    if (retired.has(input.providerSessionId)) throw Error('Retired provider session')
    const path = workspace(input.threadId)
    if (!path) {
      if (input.providerSessionId && [...sessions.values()].some(e => e.providerSessionId === input.providerSessionId))
        throw Error('Protected provider session')
      return fallback
    }
    const entry = sessions.get(input.threadId)
    checkSelection(input, entry)
    const projection = input.resumeFromSession
    const liveProjection = fallback === undefined && projection?.id === entry.providerSessionId &&
      projection?.driver === entry.driver && projection.providerInstanceId === entry.instanceId &&
      projection.model === entry.model && typeof projection.cwd === 'string' &&
      sameCheckout(projection.cwd, path.worktreePath)
    if ((fallback === undefined ? !entry.options : fallback?.driver !== entry.driver) ||
        (native(entry.driver) && (input.initialNativeThreadId !== undefined ||
          (projection !== undefined && !liveProjection))) ||
        !sameCheckout(input.runtimePolicy.cwd, path.worktreePath))
      throw Error('Provider binding changed')
    entry.session.bind()
    entry.providerSessionId = input.providerSessionId
    if (!entry.options) {
      const { threadId, providerSessionId: sessionId } = input
      const context = {
        sessionId, threadId, instanceId: entry.instanceId, driver: entry.driver, model: entry.model,
        role: path.main ? 'main' : entry.session.role, layout: entry.session.layout,
        bind: () => entry.session.bind(),
        close: () => cancel(threadId),
      }
      const binding = {
        ...context, requireProvider,
        call: async (id, request, control) => {
          if (id !== sessionId || sessions.get(threadId) !== entry)
            throw Error('Invalid provider session')
          verify(entry)
          return entry.session.call(request, control)
        },
      }
      const configure = entry.factory(context)
      if (typeof configure !== 'function') throw Error('Missing protected adapter')
      entry.options = ({ mcpServers, ...options }) =>
        configure(options, z => toolRegistry(z, binding, mcpServers?.['t3-code']))
    }
    if (native(entry.driver)) return { protected: true, driver: entry.driver }
    return fallback
  }
  async function turn({ driver, threadId, providerSessionId, modelSelection, cwd, mcpServers, prompt, signal, generate }) {
    const entry = sessions.get(threadId)
    if (!native(driver) || entry?.driver !== driver || !entry.options || !modelSelection ||
        typeof cwd !== 'string' || !sameCheckout(cwd, entry.session.cwd) ||
        typeof prompt !== 'string' || !prompt.trim() || !(signal instanceof AbortSignal))
      throw Error('Invalid protected turn')
    checkSelection({ providerSessionId, modelSelection }, entry)
    entry.session.bind()
    const control = entry.controller ? localControl(mcpServers) : undefined
    const pending = AbortSignal.any([signal, entry.session.signal])
    pending.throwIfAborted()
    if (entry.busy) throw Error('Protected turn already running')
    entry.busy = true
    try {
      return await entry.options({ prompt, signal: pending, mcpServers: control, generate })
    } finally {
      entry.busy = false
    }
  }
  function optionsFor(driver, input, hostEnvironment) {
    if (retired.has(input.providerSessionId)) throw Error('Retired provider session')
    const path = workspace(input.threadId)
    if (!path) {
      if ([...sessions.values()].some(e => e.providerSessionId && e.providerSessionId === input.providerSessionId))
        throw Error('Protected provider session')
      return input.options
    }
    const entry = sessions.get(input.threadId)
    if (input.modelSelection) checkSelection(input, entry)
    if (driver !== entry.driver || !entry.options || input.providerSessionId !== entry.providerSessionId ||
        !sameCheckout(input.options.cwd, path.worktreePath))
      throw Error('No verified sandbox adapter')
    entry.session.bind()
    return entry.options({ ...input.options, env: input.options.env ?? hostEnvironment })
  }
  async function cancel(thread) {
    const entry = sessions.get(thread)
    if (!entry) return
    sessions.delete(thread)
    if (entry.providerSessionId) retired.add(entry.providerSessionId)
    if (entry.controller) {
      clearInterval(entry.watch)
      entry.controller.abort()
    } else await service.stop(entry.session.assignmentId)
  }
  return { managed, reserve, prepare, guard, workspace, adapter, turn,
    claude: (input, hostEnvironment) => optionsFor('claudeAgent', input, hostEnvironment), cancel, async close() {
    for (const [thread, entry] of sessions) if (entry.controller) await cancel(thread)
    await service.close()
  } }
}
