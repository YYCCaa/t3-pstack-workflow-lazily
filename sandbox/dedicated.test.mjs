// test-environment: host
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from './fixture.mjs'

const release = process.env.T3_MXC_TEST_RELEASE
const server = release ? join(release, 'server') : process.env.T3_MXC_SERVER_ROOT
test('protected-only profile admits fresh local user projects and rejects fallback on restart', { skip: !server && 'Set T3_MXC_SERVER_ROOT to the protected T3 server directory' }, t => {
  const { home, repo } = fixture(t)
  const root = join(home, 'userdata/poteto-mxc')
  mkdirSync(root, { recursive: true })
  const policy = join(root, 'policy.json')
  writeFileSync(join(root, 'protected-only'), '')
  writeFileSync(policy, JSON.stringify({ enabled: true, providers: {
    codex: { driver: 'codex', verified: true },
    antigravity: { driver: 'antigravity', verified: true },
    claudeAgent: { driver: 'claudeAgent', verified: true },
  } }))
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  const db = new DatabaseSync(join(home, 'userdata/statev2.sqlite'))
  db.exec(`
    CREATE TABLE projection_projects(project_id TEXT, workspace_root TEXT, archived_at TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, project_id TEXT, title TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE orchestration_v2_projection_subagents(subagent_id TEXT, thread_id TEXT, child_thread_id TEXT, status TEXT, completed_at TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('u','p','Test','{"createdBy":"user"}',NULL,NULL), ('a','p','Agent','{"createdBy":"agent"}',NULL,NULL);
  `)
  db.prepare("INSERT INTO projection_projects VALUES ('p',?,NULL,NULL)").run(repo)
  db.close()
  async function exercise(api, cwd, disabled) {
    const input = { threadId: 'u', providerSessionId: 'ps', runtimePolicy: { cwd },
      modelSelection: { instanceId: 'codex', model: 'gpt-6.3-astra' } }
    if (disabled) {
      await assert.rejects(api.prepare(input, false), /enrolled/)
      assert.throws(() => api.workspace('u'))
      assert.throws(() => api.adapter(input, { driver: 'codex' }))
    } else {
      await assert.rejects(api.prepare(input, true), /fresh/)
      await assert.rejects(api.prepare({ ...input, threadId: 'a' }, false), /local user/)
      await assert.rejects(api.prepare({ ...input, runtimePolicy: { cwd: cwd + '-other' } }, false), /local user/)
      await api.prepare(input, false)
      assert.equal(api.workspace('u').main, true)
      assert.equal(api.adapter(input, { driver: 'codex' }).protected, true)
      for (const [role, instanceId] of [['test','codex'], ['implementation','antigravity'], ['review','claudeAgent']]) {
        const job = { role, parentThread: 'u', requestId: role, commandId: role, instanceId,
          model: 'test', goal: 'inspect', isolation: 'worktree' }
        assert.equal(await api.reserve(job), true)
        const child = 'thread:delegated-task:' + role
        assert.notEqual(api.workspace(child).worktreePath, cwd)
        await api.cancel(child)
        await assert.rejects(api.prepare({ ...input, threadId: child }, false))
      }
    }
    await api.close()
  }
  const preload = release ? pathToFileURL(join(release, 'sandbox/preload.mjs')) : new URL('./preload.mjs', import.meta.url)
  for (const disabled of [false, true]) {
    if (disabled) writeFileSync(policy, '{}')
    const result = spawnSync(release ? join(release, 'bin/node.exe') : process.execPath, ['--input-type=module', '-'], {
      input: "import assert from 'node:assert/strict'; await import(" + JSON.stringify(preload.href) + "); await (" +
        exercise.toString() + ")(globalThis.t3WorkerSandbox," + JSON.stringify(repo) + "," + disabled + ")",
      env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, T3CODE_HOME: home, T3_MXC_SERVER_ROOT: resolve(server) },
      encoding: 'utf8', windowsHide: true, timeout: 45000,
    })
    assert.equal(result.status, 0, result.stderr)
  }
})
