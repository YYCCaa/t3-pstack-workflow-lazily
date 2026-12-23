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
test('protected-only profile admits fresh local user projects and rejects fallback on restart', { skip: !server }, t => {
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
  for (const [id, extra] of Object.entries({ fork: { forkedFrom: 'u' }, tree: { worktreePath: repo },
    system: { createdBy: 'system' }, child: {}, 'thread:delegated-task:x': {} })) {
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,'p','Test',?,NULL,NULL)")
      .run(id, JSON.stringify({ createdBy: 'agent', ...extra }))
  }
  db.exec("INSERT INTO orchestration_v2_projection_subagents VALUES ('s','u','child','running',NULL)")
  db.close()
  async function exercise(api, cwd, disabled, preload) {
    const input = { threadId: 'u', providerSessionId: 'ps', runtimePolicy: { cwd },
      modelSelection: { instanceId: 'codex', model: 'gpt-6.3-astra' } }
    if (disabled) {
      await assert.rejects(api.prepare(input, false), /enrolled/)
      assert.throws(() => api.workspace('u'))
      assert.throws(() => api.adapter(input, { driver: 'codex' }))
    } else {
      await assert.rejects(api.prepare(input, true), /fresh/)
      const { readFileSync, writeFileSync, rmSync } = await import('node:fs')
      const { join } = await import('node:path')
      const { store } = await import(new URL('../continuity/store.mjs', preload))
      const home = process.env.T3CODE_HOME
      const owner = store(join(home, '.local/state/t3-pstack/continuity'), 'a')
      const policy = join(home, 'userdata/poteto-mxc/policy.json')
      const settings = JSON.parse(readFileSync(policy))
      const toggle = agentThreads => writeFileSync(policy, JSON.stringify({ ...settings, agentThreads }))
      const agent = { ...input, threadId: 'a', providerSessionId: 'agent' }
      for (const value of [undefined, 'true', 1, false]) {
        toggle(value)
        await assert.rejects(api.prepare(agent, false), /AgentsOn/)
      }
      toggle(true)
      for (const threadId of ['fork', 'tree', 'system', 'child', 'thread:delegated-task:x'])
        await assert.rejects(api.prepare({ ...agent, threadId }, false), /local user/)
      await assert.rejects(api.prepare({ ...agent, runtimePolicy: { cwd: cwd + '-other' } }, false), /local user/)
      const ignore = join(cwd, '.gitignore')
      writeFileSync(ignore, '!/.audit/poteto/\n')
      await assert.rejects(api.prepare(agent, false), /ignore/)
      assert.ok(!owner.read())
      const prior = owner.begin({ goal: 'prior', cwd })
      await assert.rejects(api.prepare(agent, false), /ignore/)
      assert.equal(owner.read().id, prior.id)
      owner.finish(prior.id)
      rmSync(ignore)
      await api.prepare(agent, false)
      assert.equal(api.workspace('a').main, true)
      await api.reserve({ role: 'test', parentThread: 'a', requestId: 'revoked', commandId: 'revoked',
        instanceId: 'codex', model: 'test', goal: 'inspect', isolation: 'worktree' })
      const worker = 'thread:delegated-task:revoked'
      assert.ok(api.workspace(worker))
      toggle(false)
      assert.throws(() => api.workspace('a'), /Inactive/)
      await new Promise(resolve => setTimeout(resolve, 1000))
      assert.throws(() => api.workspace(worker))
      await api.cancel(worker)
      await assert.rejects(api.prepare({ ...agent, providerSessionId: 'new' }, false), /Inactive/)
      owner.finish(owner.read().id)
      await assert.rejects(api.prepare({ ...agent, providerSessionId: 'again' }, false), /AgentsOn/)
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
        exercise.toString() + ")(globalThis.t3WorkerSandbox," + JSON.stringify(repo) + "," + disabled + "," + JSON.stringify(preload.href) + ")",
      env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, T3CODE_HOME: home, T3_MXC_SERVER_ROOT: resolve(server) },
      encoding: 'utf8', windowsHide: true, timeout: 45000,
    })
    assert.equal(result.status, 0, result.stderr)
  }
})
