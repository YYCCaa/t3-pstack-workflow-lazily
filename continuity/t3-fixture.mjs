import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const prefix = 'orchestration_v2_projection_'

export function t3Fixture(home) {
  const file = join(home, 'userdata', 'statev2.sqlite')
  mkdirSync(dirname(file), { recursive: true })
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const run = (sql, ...params) => {
    const db = new DatabaseSync(file, { timeout: 5000 })
    try {
      db.prepare(sql).run(...params)
    } finally {
      db.close()
    }
  }
  for (const [name, columns] of Object.entries({
    threads: 'thread_id PRIMARY KEY, active_provider_thread_id, archived_at, deleted_at, payload_json, project_id',
    provider_threads: 'provider_thread_id PRIMARY KEY, thread_id, status, payload_json',
    runs: 'run_id PRIMARY KEY, thread_id, ordinal, status, requested_at, completed_at, payload_json',
    messages: 'message_id PRIMARY KEY, thread_id, payload_json',
    nodes: 'node_id PRIMARY KEY, thread_id, kind, status',
    turn_items: 'thread_id, run_id, type, status, payload_json, ordinal',
    subagents:
      'subagent_id PRIMARY KEY, thread_id, child_thread_id, origin, status, started_at, completed_at, updated_at, completion_delivery_state, payload_json, run_id',
  }))
    run(`CREATE TABLE ${prefix}${name}(${columns})`)

  let last = Date.now()
  const now = () => new Date((last = Math.max(last + 1, Date.now()))).toISOString()
  let serial = 0

  function message(thread, text, { createdBy = 'user', role = 'user', createdAt = now() } = {}) {
    run(`INSERT INTO ${prefix}messages VALUES (?,?,?)`, 'm' + ++serial, thread,
      JSON.stringify({ createdBy, role, createdAt, text }))
  }

  function turn(thread, author = 'user', text = '') {
    const id = ++serial
    run(
      `INSERT INTO ${prefix}messages VALUES (?,?,?)`,
      'm' + id,
      thread,
      JSON.stringify({ role: 'user', createdBy: author, text, createdAt: now() }),
    )
    run(
      `INSERT INTO ${prefix}runs VALUES (?,?,?,'running',?,NULL,?)`,
      'r' + id,
      thread,
      id,
      now(),
      JSON.stringify({ userMessageId: 'm' + id }),
    )
    run(`UPDATE ${prefix}provider_threads SET status='active' WHERE thread_id=?`, thread)
    return 'r' + id
  }

  function open(thread, usedTokens = 0) {
    run(
      `INSERT OR IGNORE INTO ${prefix}threads(thread_id,active_provider_thread_id,archived_at,deleted_at,payload_json) VALUES (?,?,NULL,NULL,?)`,
      thread,
      'p:' + thread,
      JSON.stringify({ worktreePath: null }),
    )
    run(
      `INSERT OR IGNORE INTO ${prefix}provider_threads VALUES (?,?,'idle',?)`,
      'p:' + thread,
      thread,
      JSON.stringify({
        pendingBackgroundTasks: [],
        nativeThreadRef: { nativeId: 'native:' + thread },
        contextUsage: { usedTokens, maxTokens: 100 },
      }),
    )
  }

  function assistant(thread, text) {
    run(`INSERT INTO ${prefix}messages VALUES (?,?,?)`, 'm' + ++serial, thread,
      JSON.stringify({ role: 'assistant', createdBy: 'agent', text, createdAt: now() }))
  }

  function question(thread, provider, answer = 'main', labels = ['main', 'feature'], question = 'Which branch?', status = 'completed') {
    const driver = provider === 'claude' ? 'claudeAgent' : provider
    run(`UPDATE ${prefix}provider_threads SET payload_json=json_set(payload_json,'$.driver',?) WHERE thread_id=?`, driver, thread)
    if (driver === 'antigravity') {
      assistant(thread, question + ' ' + labels.join(', '))
      if (answer) turn(thread, 'user', answer)
      return
    }
    const id = provider === 'claude' ? question : 'branch'
    const options = labels.map(label => ({ label, description: 'branch' }))
    run(`INSERT INTO ${prefix}turn_items VALUES (?,?,'user_input_request',?,?,?)`, thread, 'r' + serial, status, JSON.stringify({
      nativeItemRef: { driver }, completedAt: now(), questions: [{ id, question, options }],
      questionAnswer: { questionTextById: { [id]: question }, answers: { [id]: answer } },
    }), ++serial)
  }

  function project(thread, cwd) {
    run('CREATE TABLE IF NOT EXISTS projection_projects(project_id PRIMARY KEY, workspace_root, archived_at, deleted_at)')
    run('INSERT INTO projection_projects VALUES (?,?,NULL,NULL)', thread, cwd)
    run(`UPDATE ${prefix}threads SET project_id=?, payload_json=json_set(payload_json,'$.createdBy','user') WHERE thread_id=?`, thread, thread)
  }

  function delegate(parent, child, prompt = '', origin = 'app_owned') {
    const started = now()
    run(
      `INSERT INTO ${prefix}subagents VALUES (?,?,?,?,'running',?,NULL,?,NULL,?,
        (SELECT run_id FROM ${prefix}runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1))`,
      's' + ++serial,
      parent,
      child,
      origin,
      started,
      started,
      JSON.stringify({ prompt }),
      parent,
    )
    if (origin === 'app_owned') {
      open(child)
      turn(child, 'agent')
    }
  }

  function desktop(parent, key, role, task = 'Check the assigned files', provider = 'codex') {
    const suffix = 'delegated-task:' + encodeURIComponent('command:mcp:fixture:delegate-task:' + key)
    const child = 'thread:' + suffix
    const taskId = 'node:' + suffix
    delegate(parent, child, 'Act as the ' + role + ' sub-agent for this task.\n\n' + task)
    run(`UPDATE ${prefix}subagents SET subagent_id=? WHERE child_thread_id=?`, taskId, child)
    const result = { taskId, childThreadId: child }
    const [toolName, output] = {
      codex: ['t3-code-direct.delegate_task', result],
      claude: ['mcp__t3-code__delegate_task', { content: JSON.stringify(result) }],
      antigravity: ['t3-code.delegate_task', JSON.stringify(result)],
    }[provider]
    const input = { clientRequestId: key, role, task }
    run(`INSERT INTO ${prefix}turn_items
      SELECT thread_id, run_id, 'dynamic_tool', 'completed', json_set(?, '$.startedAt', started_at), 1
      FROM ${prefix}subagents WHERE subagent_id=?`,
      JSON.stringify({ toolName, input, output }), taskId)
    return child
  }

  function end(thread, status = 'completed') {
    const at = now()
    run(
      `UPDATE ${prefix}runs SET status=?, completed_at=? WHERE thread_id=? AND status='running'`,
      status,
      at,
      thread,
    )
    run(`UPDATE ${prefix}provider_threads SET status='idle' WHERE thread_id=?`, thread)
    run(
      `UPDATE ${prefix}subagents SET status=?, completed_at=? WHERE child_thread_id=? AND completed_at IS NULL`,
      status,
      now(),
      thread,
    )
  }
  return { file, run, open, project, message, turn, assistant, question, delegate, desktop, end }
}
