import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { bridge } from './bridge.mjs'
import { claudeProvider } from './claude.mjs'
import { subscriptionProvider } from './subscription.mjs'
import { verifyFiles } from './worktree.mjs'
import { sameCheckout } from '../continuity/store.mjs'

const home = resolve(process.env.T3CODE_HOME || join(homedir(), '.t3'))
const data = join(home, 'userdata')
const root = join(data, 'poteto-mxc')
mkdirSync(root, { recursive: true })
const registry = join(homedir(), '.local/state/t3-pstack/continuity')
const configFile = join(root, 'policy.json')
// The dedicated deployment never falls back to ordinary T3, even if enrollment is removed.
const dedicated = existsSync(join(root, 'protected-only'))
function policy() {
  try { return JSON.parse(readFileSync(configFile, 'utf8')) }
  catch (err) { if (err.code === 'ENOENT') return {}; throw err }
}
function enrollments(settings) {
  if (settings.enabled !== true) return {}
  if (settings.providers !== undefined) return settings.providers ?? {}
  return settings.claudeVerified === true ? { claudeAgent: { driver: 'claudeAgent', verified: true } } : {}
}
const installed = new Map([['claudeAgent', claudeProvider], ['codex', subscriptionProvider],
  ['antigravity', subscriptionProvider]])
const providers = new Map()
for (const [instanceId, entry] of Object.entries(enrollments(policy()))) {
  const driver = entry?.driver
  const load = installed.get(driver)
  if (!load || entry.verified !== true) continue
  const server = realpathSync.native(process.env.T3_MXC_SERVER_ROOT)
  const factory = globalThis.t3SandboxTestProvider
    ? await globalThis.t3SandboxTestProvider(server, driver)
    : await load(server)
  providers.set(instanceId, {
    driver, factory,
    verified(model) {
      const current = enrollments(policy())[instanceId]
      return current?.driver === driver && current.verified === true &&
        (current.models === undefined || (Array.isArray(current.models) && current.models.includes(model)))
    },
  })
}
const prefix = 'orchestration_v2_projection_'
function read(sql, ...args) {
  const db = new DatabaseSync(join(data, 'statev2.sqlite'), { readOnly: true, timeout: 1000 })
  try { return db.prepare(sql).get(...args) } finally { db.close() }
}
const api = bridge({
  root: realpathSync.native(root), registry, providers,
  dedicated,
  userTask(thread, cwd) {
    if (!dedicated || !cwd || thread.startsWith('thread:delegated-task:')) return
    const row = read(`SELECT t.title, p.workspace_root, json_extract(t.payload_json,'$.createdBy') AS creator FROM ${prefix}threads t
      JOIN projection_projects p ON t.project_id=p.project_id
      WHERE t.thread_id=? AND t.archived_at IS NULL AND t.deleted_at IS NULL
      AND p.archived_at IS NULL AND p.deleted_at IS NULL
      AND json_extract(t.payload_json,'$.forkedFrom') IS NULL
      AND json_extract(t.payload_json,'$.worktreePath') IS NULL
      AND NOT EXISTS(SELECT 1 FROM ${prefix}subagents WHERE child_thread_id=t.thread_id)`, thread)
    if (!row || !sameCheckout(cwd, row.workspace_root)) return
    if (row.creator === 'agent') {
      if (policy().agentThreads !== true)
        throw Error('Agent threads are disabled. Run serve.ps1 AgentsOn to allow them.')
    } else if (row.creator !== 'user') return
    return row.title?.trim() || 'Protected T3 task'
  },
  enabled: () => policy().enabled === true,
  authorizeMain(thread) {
    const row = read(`SELECT json_extract(payload_json,'$.createdBy') AS creator FROM ${prefix}threads
      WHERE thread_id=? AND deleted_at IS NULL AND archived_at IS NULL`, thread)
    return !!row && (row.creator !== 'agent' || policy().agentThreads === true)
  },
  authorize(thread, parentId, id, childThread, requireBinding) {
    const record = read('SELECT t.thread_id, s.thread_id AS parent, s.child_thread_id, s.status, s.completed_at FROM ' +
      prefix + 'threads t LEFT JOIN ' + prefix + 'subagents s ON s.subagent_id=? ' +
      'WHERE t.thread_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL', id, thread)
    return !!record && ((!requireBinding && record.parent === null) ||
      (record.parent === thread && record.child_thread_id === childThread &&
        record.status === 'running' && !record.completed_at))
  },
  replacement(thread, requestId) {
    return policy().replacements?.find(g => g.parentThread === thread && g.requestId === requestId)?.previous
  },
  grants(thread, role, base) {
    const grant = policy().assignments?.find(g => g.parentThread === thread && g.role === role && g.base === base)
    if (!grant && dedicated) return { evidence: [], tools: [] }
    if (!grant) throw Error('No host grant for this role and base')
    for (const file of grant.evidence ?? []) verifyFiles(file)
    return grant
  },
  transcript(id) {
    const snapshot = policy().transcripts?.find(entry => entry.assignmentId === id)
    if (!snapshot) throw Error('Unavailable transcript')
    return snapshot.text
  },
})
Object.defineProperty(globalThis, 't3WorkerSandbox', { value: Object.freeze(api) })
