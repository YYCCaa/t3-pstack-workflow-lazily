// test-environment: host
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { cli, fixture, init } from './hooks-fixture.mjs'

test('desktop reads refuse junctions and hard links in the verifier checkout', async t => {
  const { t3, repo, tree, agent, parent, env } = fixture(t)
  init(repo)('worktree', 'add', '-b', 'worker', tree)
  await parent()
  const thread = t3.desktop('p', 'inspect', 'reviewer', tree)
  await agent('codex', thread, tree).run('worker')
  mkdirSync(join(tree, 'src'))
  writeFileSync(join(tree, 'src/file'), 'inside')
  writeFileSync(join(repo, 'secret'), 'outside')
  symlinkSync(join(tree, 'src'), join(tree, 'alias'), 'junction')
  symlinkSync(repo, join(tree, 'outside'), 'junction')
  linkSync(join(repo, 'secret'), join(tree, 'hardlink'))
  for (const file of ['alias/file', 'outside/secret', 'hardlink'])
    await assert.rejects(promisify(execFile)(process.execPath, [cli, 'read', file], {
      cwd: tree, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true,
    }), /regular file/)
})
