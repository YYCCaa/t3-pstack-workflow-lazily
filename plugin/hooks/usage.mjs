import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

const tailBytes = 1024 * 1024

function fraction(used, capacity) {
  return Number.isSafeInteger(used) &&
    Number.isSafeInteger(capacity) &&
    capacity > 0 &&
    used >= 0
    ? used / capacity
    : null
}

function read(fd, start, length) {
  const bytes = Buffer.alloc(length)
  if (readSync(fd, bytes, 0, length, start) !== length) throw Error('Incomplete read')
  return bytes.toString('utf8')
}

function* recordsNewestFirst(file, session) {
  if (!isAbsolute(file) || !file.endsWith('.jsonl') || !lstatSync(file).isFile()) return
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    if (session) {
      const first = read(fd, 0, Math.min(size, 256 * 1024)).split('\n', 1)[0]
      const meta = JSON.parse(first)
      if (meta.type !== 'session_meta' || meta.payload.id !== session) return
    }
    const start = Math.max(0, size - tailBytes)
    const lines = read(fd, start, size - start).split('\n')
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      if (lines[i].trim()) yield JSON.parse(lines[i])
    }
  } finally {
    closeSync(fd)
  }
}

function settingsText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

function codexWindow(file, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return null
  const limit = Math.floor(size * 18 / 19)
  let dir = dirname(file)
  while (basename(dir) !== 'sessions') {
    if (dirname(dir) === dir) return limit
    dir = dirname(dir)
  }
  const root = settingsText(join(dirname(dir), 'config.toml')).split(/^[ \t]*\[/m, 1)[0]
  const match = /^[ \t]*model_auto_compact_token_limit[ \t]*=[ \t]*(\d(?:_?\d)*)[ \t]*(?:#.*)?$/m.exec(root)
  const configured = Number(match?.[1].replaceAll('_', ''))
  return configured > 0 ? Math.min(limit, configured) : limit
}

function codex({ session_id, transcript_path, model }) {
  let current
  for (const { type, payload } of recordsNewestFirst(transcript_path, session_id)) {
    if (type === 'compacted' || type === 'turn_context') return null
    // A tool hook can run before token_count catches up to this response.
    if (type === 'token_usage_record' && !current) {
      if (payload.thread_id !== session_id || (model && payload.model !== model)) return null
      current = payload
    }
    if (type !== 'event_msg') continue
    if (['context_compacted', 'task_started'].includes(payload.type)) return null
    if (payload.type === 'token_count') {
      const info = payload.info
      const usage = current ? current.usage : info?.last_token_usage
      return fraction(usage?.total_tokens, codexWindow(transcript_path, info?.model_context_window))
    }
  }
  return null
}

function claudeWindow(root, model, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return null
  const env = process.env
  if ([env.DISABLE_COMPACT, env.DISABLE_AUTO_COMPACT].some((value) => /^(1|true|yes|on)$/i.test(value)))
    return size

  const project = env.CLAUDE_PROJECT_DIR
  const files = project
    ? [join(project, '.claude', 'settings.local.json'), join(project, '.claude', 'settings.json')]
    : []
  files.push(join(root, 'settings.json'))
  const key = model.replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '')
  const match = /^(\d+)([km]?)$/i.exec(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
  let window
  if (match) {
    const scale = { k: 1000, m: 1000000 }[match[2].toLowerCase()] ?? 1
    const tokens = Number(match[1]) * scale
    if (Number.isSafeInteger(tokens)) window = Math.max(100000, tokens)
  }
  let enabled
  for (const file of files) {
    const settings = JSON.parse(settingsText(file) || '{}')
    enabled ??= settings.autoCompactEnabled
    if (enabled === false) return size
    window ??= settings.modelSettings?.[key]?.autoCompactWindow ?? settings.autoCompactWindow
    if (enabled !== undefined && window !== undefined) break
  }

  const pct = Number(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE)
  const override = pct >= 1 && pct <= 100
  if (window === undefined || window === 'auto') {
    const full = override || key === 'claude-opus-4-6' || key === 'claude-sonnet-4-6'
    window = size === 1000000 && !full ? 400000 : size
  }
  if (!Number.isSafeInteger(window) || window <= 0) return null
  return Math.floor(Math.min(size, window) * (override ? pct : 100) / 100)
}

function claude({ session_id, transcript_path, context_window }) {
  const projects = dirname(dirname(transcript_path))
  if (basename(projects) !== 'projects' || basename(transcript_path) !== session_id + '.jsonl')
    return null
  for (const row of recordsNewestFirst(transcript_path)) {
    if (row.type === 'system' && row.subtype === 'compact_boundary') return null
    if (row.type !== 'assistant') continue
    const { role, model, usage } = row.message
    if (
      row.sessionId !== session_id ||
      row.isSidechain ||
      role !== 'assistant' ||
      typeof model !== 'string' ||
      !model
    )
      return null
    const inputs = [
      usage.input_tokens,
      usage.cache_creation_input_tokens,
      usage.cache_read_input_tokens,
    ]
    if (!inputs.every((n) => Number.isSafeInteger(n) && n >= 0)) return null
    return fraction(
      inputs.reduce((a, b) => a + b),
      claudeWindow(dirname(projects), model, context_window?.context_window_size),
    )
  }
  return null
}

function protobufField(bytes, number, wire) {
  let pos = 0
  function varint() {
    let value = 0
    for (let shift = 0; pos < bytes.length && shift < 64; shift += 7) {
      const byte = bytes[pos++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    throw Error('Invalid varint')
  }
  let found
  while (pos < bytes.length) {
    const tag = varint()
    if (tag < 8 || tag > 0xffffffff) throw Error('Invalid tag')
    const kind = tag & 7
    let value
    if (kind === 0) value = varint()
    else if (kind === 2) {
      const length = varint()
      if (tag >>> 3 === number) value = bytes.subarray(pos, pos + length)
      pos += length
    } else if (kind === 1 || kind === 5) pos += kind === 1 ? 8 : 4
    else throw Error('Unknown wire type')
    if (pos > bytes.length) throw Error('Truncated field')
    if (tag >>> 3 === number) {
      if (kind !== wire || found !== undefined) throw Error('Ambiguous field')
      found = value
    }
  }
  return found
}

function antigravity({
  conversationId,
  rootConversationId,
  transcriptPath,
  artifactDirectoryPath,
}) {
  if (rootConversationId && rootConversationId !== conversationId) return null
  if (typeof conversationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(conversationId)) return null
  const artifacts = transcriptPath
    ? dirname(dirname(dirname(transcriptPath)))
    : artifactDirectoryPath
  const root = dirname(dirname(artifacts))
  if (!isAbsolute(root) || !/^antigravity(-cli|-acp)?$/.test(basename(root))) return null
  if (normalize(artifacts) !== join(root, 'brain', conversationId)) return null
  if (
    transcriptPath &&
    normalize(transcriptPath) !== join(artifacts, '.system_generated', 'logs', 'transcript.jsonl')
  )
    return null
  const file = join(root, 'conversations', conversationId + '.db')
  if (!lstatSync(file).isFile()) return null
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const session = db.prepare('SELECT cascade_id FROM trajectory_meta LIMIT 2').all()
    if (session.length !== 1 || session[0].cascade_id !== conversationId) return null
    const row = db
      .prepare(
        'SELECT CASE WHEN length(data) <= ? THEN data END AS data FROM gen_metadata ORDER BY idx DESC LIMIT 1',
      )
      .get(8 * 1024 * 1024)
    if (!row?.data) return null
    // agy 1.6.1 chat_model.chat_start_metadata.context_window_metadata
    const chat = protobufField(row.data, 1, 2)
    const start = protobufField(chat, 9, 2)
    const context = protobufField(start, 10, 2)
    return fraction(protobufField(context, 1, 0), protobufField(context, 4, 0))
  } finally {
    db.close()
  }
}

export function nativeFraction(provider, input) {
  try {
    if (provider === 'antigravity') return antigravity(input)
    if (input.agent_id || typeof input.session_id !== 'string' || !input.session_id) return null
    if (provider === 'codex') return codex(input)
    if (provider === 'claude') return claude(input)
  } catch {
  }
  return null
}
