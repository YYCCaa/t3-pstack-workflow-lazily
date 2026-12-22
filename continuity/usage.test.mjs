// test-environment: mxc
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { nativeFraction } from './usage.mjs'

const id = 'f2200196-e751-46dd-b089-1f149b4c8f4f'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'poteto-usage-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return (...parts) => {
    const path = join(root, ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
}

function transcript(path, ...rows) {
  writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
  return { session_id: id, transcript_path: path }
}

test('Codex uses the latest request, including one awaiting its token_count event', (t) => {
  const file = join(fixture(t)('sessions'), 'rollout-date-' + id + '.jsonl')
  const header = { type: 'session_meta', payload: { id } }
  const info = {
    last_token_usage: { total_tokens: 75 },
    total_token_usage: { total_tokens: 9500 },
    model_context_window: 100,
  }
  const count = { type: 'event_msg', payload: { type: 'token_count', info } }
  const current = {
    type: 'token_usage_record',
    payload: { thread_id: id, usage: { total_tokens: 83 } },
  }
  const read = (...rows) => nativeFraction('codex', transcript(file, header, ...rows))
  assert.equal(read(count), 0.75)
  assert.equal(read({ type: 'response_item', text: 'x'.repeat(2_000_000) }, count, current), 0.83)
  assert.equal(read(count, { type: 'compacted' }), null)
  assert.equal(
    read(count, { type: 'event_msg', payload: { type: 'token_count', info: null } }),
    null,
  )
  assert.equal(
    read(count, { ...current, payload: { ...current.payload, thread_id: 'other' } }),
    null,
  )
  assert.equal(
    nativeFraction(
      'codex',
      transcript(file, { type: 'session_meta', payload: { id: 'other' } }, count),
    ),
    null,
  )
  for (const total_tokens of [-1, '1', 101, 0.1, null, undefined]) {
    info.last_token_usage.total_tokens = total_tokens
    assert.equal(read(count), null)
  }
})

test('Claude uses main assistant input and both caches against a fresh, exact model catalog entry', (t) => {
  for (const key of ['CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_DISABLE_1M_CONTEXT']) {
    const previous = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  const dir = fixture(t)
  const file = join(dir('projects', 'project'), id + '.jsonl')
  const catalog = join(dir('cache', 'model-catalog'), 'account-cc.json')
  const model = 'claude-opus-5-5'
  const usage = {
    input_tokens: 4,
    cache_creation_input_tokens: 11,
    cache_read_input_tokens: 60,
    output_tokens: 10,
  }
  const row = {
    type: 'assistant',
    sessionId: id,
    isSidechain: false,
    message: { role: 'assistant', model, usage },
  }
  const read = (...rows) => nativeFraction('claude', transcript(file, row, ...rows))
  const cache = (staleAt) =>
    writeFileSync(
      catalog,
      JSON.stringify({
        staleAt,
        catalog: {
          surface: 'cc',
          config: { models: [{ id: model, runtime: { max_input_tokens: 100 } }] },
        },
      }),
    )
  assert.equal(read(), null)
  cache(Date.now() + 60000)
  assert.equal(read({ type: 'user', message: { content: JSON.stringify(row) } }), 0.75)
  assert.equal(read({ ...row, sessionId: 'other' }), null)
  assert.equal(read({ ...row, message: { ...row.message, model: 'other' } }), null)
  assert.equal(read({ type: 'system', subtype: 'compact_boundary' }), null)
  assert.equal(read({ ...row, isSidechain: true }), null)
  cache(Date.now() - 1)
  assert.equal(read(), null)
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '150'
  assert.equal(read(), 0.5)
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = 'bad'
  assert.equal(read(), null)
})

test('Antigravity uses only the newest matching generation for Gemini and Claude', (t) => {
  const dir = fixture(t)
  for (const [app, modelName] of [
    ['antigravity-acp', 'gemini-4-neon-high'],
    ['antigravity-cli', 'claude-opus-5-5-high'],
    ['antigravity', 'gemini-4-neon-high'],
  ]) {
    const transcriptPath = join(
      dir(app, 'brain', id, '.system_generated', 'logs'),
      'transcript.jsonl',
    )
    const read = (extra) =>
      nativeFraction('antigravity', { conversationId: id, modelName, transcriptPath, ...extra })
    const db = new DatabaseSync(join(dir(app, 'conversations'), id + '.db'))
    try {
      db.exec(
        'CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)',
      )
      db.prepare('INSERT INTO trajectory_meta VALUES (?)').run(id)
      const insert = db.prepare('INSERT INTO gen_metadata(data) VALUES (?)')
      insert.run(Buffer.from([18, 1, 5, 10, 10, 74, 8, 82, 6, 8, 150, 1, 32, 200, 1]))
      assert.equal(read(), 0.75)
      assert.equal(read({ rootConversationId: 'other' }), null)
      assert.equal(read({ conversationId: '../other' }), null)
      db.exec("UPDATE trajectory_meta SET cascade_id='other'")
      assert.equal(read(), null)
      db.prepare('UPDATE trajectory_meta SET cascade_id=?').run(id)
      for (const bytes of [
        [10, 255],
        [10, 8, 74, 6, 82, 4, 8, 1, 32, 0],
        [10, 8, 74, 6, 82, 4, 8, 9, 32, 8],
      ]) {
        insert.run(Buffer.from(bytes))
        assert.equal(read(), null)
      }
    } finally {
      db.close()
    }
  }
})

test('missing telemetry, arbitrary text and host usage never supply a fraction', () => {
  for (const provider of ['codex', 'claude', 'antigravity', 'other']) {
    for (const input of [
      null,
      {},
      {
        session_id: id,
        conversationId: id,
        contextUsage: { usedTokens: 80, maxTokens: 100 },
        tool_input: { context_window: { used_percentage: 80 } },
      },
    ])
      assert.equal(nativeFraction(provider, input), null)
  }
})
