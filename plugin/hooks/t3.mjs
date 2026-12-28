import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'

export const dbFile = join(
  process.env.T3CODE_HOME || join(homedir(), '.t3'),
  'userdata',
  'statev2.sqlite',
)
const table = 'orchestration_v2_projection_'
const terminalTools = new Set(['completed', 'failed', 'interrupted'])
const terminalRuns = new Set([...terminalTools, 'rolled_back'])
const terminalChildren = new Set([...terminalTools, 'cancelled'])

function query(file, action) {
  if (!existsSync(file)) throw Error('T3 database not found')
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 })
  try {
    db.exec('BEGIN')
    return action((sql, ...params) => db.prepare(sql).all(...params))
  } finally {
    db.close()
  }
}

const nested = (input) =>
  !!input.agent_id || !!(input.rootConversationId && input.rootConversationId !== input.conversationId)

// T3 may provide the thread ID only to shells, not to provider hook processes.
// Only match the active native session. Never infer a thread from the workspace.
export function identify(input, thread = process.env.T3CODE_THREAD_ID, file = dbFile) {
  const native = input.session_id || input.conversationId
  if (nested(input) || (!thread && !native)) return {}
  try {
    return query(file, (all) => {
      const rows = all(
        `SELECT t.thread_id AS thread,
      json_extract(p.payload_json,'$.nativeThreadRef.nativeId') AS native
      FROM ${table}threads t
      JOIN ${table}provider_threads p ON p.provider_thread_id=t.active_provider_thread_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND ${thread ? 't.thread_id=?' : "json_extract(p.payload_json,'$.nativeThreadRef.nativeId')=?"}
      LIMIT 2`,
        thread || native,
      )
      if (rows.length !== 1) return rows.length ? {} : { thread }
      const row = rows[0]
      if (native && row.native && native !== row.native) return {}
      const result = { thread: row.thread }
      if ((input.hook_event_name || input.hookEventName) === 'Stop')
        result.pending = !!all(
          `SELECT 1 FROM ${table}subagents
        WHERE thread_id=? AND (completed_at IS NULL OR completion_delivery_state='pending') LIMIT 1`,
          row.thread,
        ).length
      return result
    })
  } catch {
    return { thread, unavailable: true }
  }
}

export function identifyTool(input, thread = process.env.T3CODE_THREAD_ID, file) {
  const child = nested(input)
  const host = child ? { session_id: input.rootConversationId ?? input.session_id } : input
  const info = identify(host, thread, file)
  if (thread && !info.thread) return { thread, mismatch: true, nested: child }
  return { ...info, nested: child }
}

const roles = new Map([
  ['implementation', 'implementation'], ['research', 'research'], ['design', 'design'],
  ['review', 'auditor'], ['test', 'tester'], ['reviewer', 'auditor'],
  ['auditor', 'auditor'], ['tester', 'tester'], ['verifier', 'verifier'],
])
export const verificationRole = role => /^(?:review|reviewer|audit|auditor|test|tester|verify|verifier|verification)$/i.test(role)
export const desktopRoleAllowed = role => roles.has(role)

// T3 0.1.16 prepends a sentence for named roles. A general task can supply
// that same sentence, so authorize only the parent's actual tool input.
function desktopRole(all, row) {
  const request = /^node:delegated-task:command%3Amcp%3A[^%]+%3Adelegate-task%3A(.+)$/.exec(row.assignmentId)
  if (!request) return
  const requestId = decodeURIComponent(request[1])
  const calls = all(
    `SELECT json_remove(i.payload_json,'$.input.isolation') AS payload_json, i.status, i.run_id, r.status AS runStatus,
        json_extract(i.payload_json,'$.toolName') IN
          ('t3-code-direct.delegate_task','mcp__t3-code__delegate_task','t3-code.delegate_task') AS delegation,
        coalesce(json_extract(i.payload_json,'$.output.content'), json_extract(i.payload_json,'$.output')) AS result
      FROM ${table}turn_items i
      JOIN ${table}threads t ON t.thread_id=i.thread_id AND t.archived_at IS NULL AND t.deleted_at IS NULL
      LEFT JOIN ${table}runs r ON r.thread_id=i.thread_id AND r.run_id=i.run_id
      WHERE i.thread_id=? AND i.type='dynamic_tool'
        AND (json_extract(i.payload_json,'$.input.clientRequestId')=? OR
          (delegation AND (instr(result,?)>0 OR instr(result,?)>0)))
      ORDER BY r.ordinal, i.ordinal`,
    row.parent, requestId, JSON.stringify(row.assignmentId), JSON.stringify(row.child),
  )
  const first = calls[0]
  if (!first?.delegation || first.run_id !== row.dispatchRun || !['running', 'completed'].includes(first.runStatus)) return
  const original = JSON.parse(first.payload_json)
  const starting = calls.length === 1 && first.status === 'running' && first.result == null
  if ((!starting || original.startedAt != null) && !(Date.parse(original.startedAt) <= Date.parse(row.started))) return
  for (const call of calls) {
    if (call !== first) {
      if (!call.runStatus) return
      const payload = JSON.parse(call.payload_json)
      if (payload.toolName !== original.toolName || !isDeepStrictEqual(payload.input, original.input)) return
      if (call.result == null && ['pending', 'running', 'failed', 'interrupted'].includes(call.status)) continue
    }
    if (starting) continue
    if (!['running', 'completed'].includes(call.status) || call.result == null) return
    const result = JSON.parse(call.result)
    if (result.taskId !== row.assignmentId || result.childThreadId !== row.child) return
  }
  const input = original.input
  if (input?.clientRequestId !== requestId || input.target?.environmentId)
    return
  if (row.prompt?.split(/\r?\n/, 1)[0] !== 'Act as the ' + input.role + ' sub-agent for this task.') return
  return roles.get(input.role)
}

export function offRequest(thread, file = dbFile) {
  try {
    return query(file, all => {
      const [row] = all(`SELECT json_extract(payload_json,'$.text') AS text,
          json_extract(payload_json,'$.createdAt') AS at, json_extract(payload_json,'$.createdBy') AS author
        FROM ${table}messages WHERE thread_id=? AND json_extract(payload_json,'$.role')='user'
        ORDER BY at DESC, rowid DESC LIMIT 1`, thread)
      if (row?.author !== 'user' || typeof row.text !== 'string') return
      const match = /^[/$](?:t3-pstack:)?poteto-mode off(?: (\S+))?$/.exec(row.text.trim())
      if (!match) return
      const target = match[1] ?? thread
      if (target !== thread && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(target) &&
          !all(`SELECT 1 FROM ${table}threads WHERE thread_id=?`, target).length) return
      return { thread: target, at: Date.parse(row.at) }
    })
  } catch {
    return null
  }
}

// Only check names in the assistant's question. The model interprets free text from the user.
function mentions(text, branch) {
  const name = branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![\\p{L}\\p{N}_./-])' + name + '(?![\\p{L}\\p{N}_/-]|\\.\\w)', 'u').test(text)
}

const label = text => text.replace(/\s+\(Recommended\)\s*$/i, '')

export function confirmed(thread, branch, from, since, file = dbFile, modeStart) {
  return query(file, all => {
    const [provider] = all(`SELECT json_extract(p.payload_json,'$.driver') AS driver
      FROM ${table}threads t JOIN ${table}provider_threads p ON p.provider_thread_id=t.active_provider_thread_id
      WHERE t.thread_id=?`, thread)
    if (provider?.driver === 'antigravity') {
      const messages = all(`SELECT json_extract(payload_json,'$.role') AS role,
          json_extract(payload_json,'$.createdBy') AS author,
          json_extract(payload_json,'$.text') AS text
        FROM ${table}messages WHERE thread_id=? AND json_extract(payload_json,'$.createdAt')>? ORDER BY json_extract(payload_json,'$.createdAt'), rowid`,
        thread, since || (modeStart ? new Date(modeStart).toISOString() : ''))
      let question = ''
      for (const { role, author, text } of messages) {
        if (role === 'assistant' && text) question += '\n' + text
        if (role !== 'user') continue
        if (author === 'user' && !/^\s*[/$](?:t3-pstack:)?poteto-mode(?:\s|$)/.test(text) &&
            mentions(question, branch) && (!from || mentions(question, from))) return true
        question = ''
      }
      return false
    }
    const cards = all(`SELECT payload_json FROM ${table}turn_items
      WHERE thread_id=? AND type='user_input_request' AND status='completed'
        AND json_extract(payload_json,'$.completedAt')>? ORDER BY json_extract(payload_json,'$.completedAt') DESC`, thread, since)
    for (const row of cards) {
      const { questions, questionAnswer } = JSON.parse(row.payload_json)
      for (const { id, question, options } of questions ?? []) {
        const offered = (options ?? []).map(option => label(option.label))
        if (!offered.includes(branch)) continue
        const answer = questionAnswer?.answers?.[id]
        const text = questionAnswer?.questionTextById?.[id] ?? question
        if (from && !offered.includes(from) && !mentions(text, from)) return false
        const values = Array.isArray(answer) ? answer : [answer]
        return values.length > 0 && values.every(value => typeof value === 'string' && value.trim() &&
          (!offered.includes(label(value)) || label(value) === branch))
      }
    }
    return false
  })
}

export function desktopProject(thread, file = dbFile, activeMain = false) {
  return query(file, all => all(
    `SELECT p.workspace_root AS root FROM ${table}threads t
     JOIN projection_projects p ON p.project_id=t.project_id
     WHERE t.thread_id=? AND t.archived_at IS NULL AND t.deleted_at IS NULL
       AND p.archived_at IS NULL AND p.deleted_at IS NULL
       AND (? OR json_extract(t.payload_json,'$.createdBy')='user')
       AND NOT EXISTS(SELECT 1 FROM ${table}subagents WHERE child_thread_id=t.thread_id)`,
    thread, Number(activeMain),
  )[0]?.root)
}

export function assignment(thread, file = dbFile) {
  const unknown = thread.startsWith('thread:delegated-task:') ? { unknown: true } : null
  try {
    return query(file, (all) => {
      const [row] = all(
        `SELECT s.subagent_id AS assignmentId, s.thread_id AS parent, s.run_id AS dispatchRun,
          s.status, s.started_at AS started,
          s.completed_at AS completed, json_extract(s.payload_json,'$.prompt') AS prompt,
          json_extract(s.payload_json,'$.title') AS title,
          t.thread_id AS child, json_extract(t.payload_json,'$.worktreePath') AS worktreePath,
          p.status AS provider
        FROM ${table}subagents s
        LEFT JOIN ${table}threads t ON t.thread_id=s.child_thread_id
          AND t.deleted_at IS NULL AND t.archived_at IS NULL
        LEFT JOIN ${table}provider_threads p ON p.provider_thread_id=t.active_provider_thread_id
          AND p.thread_id=t.thread_id
        WHERE s.child_thread_id=? AND s.origin='app_owned'
        ORDER BY coalesce(s.started_at, s.updated_at) DESC, s.rowid DESC LIMIT 1`,
        thread,
      )
      if (!row) return unknown
      const [run] = all(
        `SELECT r.status, r.requested_at AS requested, r.completed_at AS completed,
          json_extract(m.payload_json,'$.createdBy') AS author
        FROM ${table}runs r
        LEFT JOIN ${table}messages m ON m.message_id=json_extract(r.payload_json,'$.userMessageId')
          AND m.thread_id=r.thread_id
        WHERE r.thread_id=? ORDER BY r.ordinal DESC LIMIT 1`,
        thread,
      )
      if (row.completed && run?.author === 'user' && run.requested > row.completed)
        return { takeover: true }
      const lines = (row.prompt ?? '').split(/\r?\n/).filter((line) => /^CONTINUITY\s/.test(line))
      const match =
        lines.length === 1 && /^CONTINUITY[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]*$/.exec(lines[0])
      const startedAt = Date.parse(row.started)
      const desktop = row.assignmentId.startsWith('node:delegated-task:')
      const role = desktop && desktopRole(all, row)
      return {
        assignmentId: row.assignmentId,
        ...(desktop ? {
          desktop: true,
          dispatchRun: row.dispatchRun,
          role,
          goal: row.title?.trim() || 'T3 delegated task',
        } : {}),
        parent: row.parent,
        brief: match && match[1] === row.parent ? { id: match[2], role: match[3] } : null,
        worktreePath: row.worktreePath,
        startedAt,
        active:
          !!row.assignmentId &&
          !!row.child &&
          (!desktop || (!!role && thread === 'thread:' + row.assignmentId.slice('node:'.length))) &&
          Number.isFinite(startedAt) &&
          row.status === 'running' &&
          !row.completed &&
          row.provider === 'active' &&
          run?.status === 'running' &&
          !run.completed &&
          run.author === 'agent',
      }
    })
  } catch {
    return unknown
  }
}

function settledThread(all, id, native) {
  const runs = all(`SELECT status, completed_at FROM ${table}runs WHERE thread_id=?`, id)
  if (!native && !runs.length) return false
  if (runs.some((run) => !run.completed_at || !terminalRuns.has(run.status))) return false
  const providers = all(
    `SELECT p.status, p.payload_json, p.provider_thread_id=t.active_provider_thread_id AS current
    FROM ${table}provider_threads p LEFT JOIN ${table}threads t ON t.thread_id=p.thread_id
    WHERE p.thread_id=?`,
    id,
  )
  if (!native && !providers.some((provider) => provider.current)) return false
  for (const provider of providers) {
    const pending = JSON.parse(provider.payload_json).pendingBackgroundTasks
    if (provider.status !== 'idle' || !Array.isArray(pending) || pending.length) return false
  }
  const tools = all(`SELECT status FROM ${table}nodes WHERE thread_id=? AND kind='tool_call'`, id)
  return tools.every((tool) => terminalTools.has(tool.status))
}

export function stopped(thread, file = dbFile, parentThread) {
  try {
    return query(file, (all) => {
      const threads = new Map([[thread, false]])
      for (const [id, native] of threads) {
        if (!settledThread(all, id, native)) return false
        const links = all(
          `SELECT thread_id AS parent, child_thread_id AS child, origin, status, completed_at AS completed
          FROM ${table}subagents WHERE thread_id=? OR child_thread_id=?`,
          id,
          id,
        )
        if (
          id === thread &&
          parentThread &&
          !links.some(
            (link) =>
              link.child === thread && link.parent === parentThread && link.origin === 'app_owned',
          )
        )
          return false
        for (const { child, origin, status, completed } of links) {
          if (!child || !completed) return false
          const providerChild = origin === 'provider_native'
          if (!providerChild && origin !== 'app_owned') return false
          if (!terminalChildren.has(status) && !(providerChild && status === 'idle')) return false
          if (child !== id && !threads.has(child)) threads.set(child, providerChild)
        }
      }
      return true
    })
  } catch {
    return false
  }
}
