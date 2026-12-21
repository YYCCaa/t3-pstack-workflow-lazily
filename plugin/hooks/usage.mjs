import { closeSync, fstatSync, lstatSync, openSync, opendirSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

const tailBytes = 1024 * 1024

function fraction(used, capacity) {
  return Number.isSafeInteger(used) &&
    Number.isSafeInteger(capacity) &&
    capacity > 0 &&
    used >= 0 &&
    used <= capacity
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
      return fraction(usage?.total_tokens, info?.model_context_window)
    }
  }
  return null
}

function claudeCapacity(root, model) {
  const override = process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS
  if (override) return /^\d+$/.test(override) ? Number(override) : null
  if (['1', 'true'].includes(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT)) return null
  const dir = opendirSync(join(root, 'cache', 'model-catalog'))
  let capacity
  try {
    for (let i = 0; i < 32; i++) {
      const entry = dir.readSync()
      if (!entry) return capacity
      if (!entry.isFile() || !entry.name.endsWith('-cc.json')) continue
      const fd = openSync(join(dir.path, entry.name), 'r')
      try {
        const size = fstatSync(fd).size
        if (size > 256 * 1024) return null
        const { catalog, staleAt } = JSON.parse(read(fd, 0, size))
        if (catalog.surface !== 'cc' || !Number.isSafeInteger(staleAt) || staleAt <= Date.now())
          continue
        const match = catalog.config.models.find((entry) => entry.id === model)
        if (!match) continue
        const limit = match.runtime.max_input_tokens
        if (capacity !== undefined && capacity !== limit) return null
        capacity = limit
      } finally {
        closeSync(fd)
      }
    }
  } finally {
    dir.closeSync()
  }
  return null
}

function claude({ session_id, transcript_path }) {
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
      claudeCapacity(dirname(projects), model),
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
