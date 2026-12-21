import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { dispatchFiles, prepareDispatch } from './dispatch.mjs'
import { preparePlaybooks } from './playbooks.mjs'

const read = (path) => readFileSync(path, 'utf8')
const mode = 'skills/poteto-mode/'
function originals() {
  if (process.env.PSTACK_PLUGIN_ROOT) return [process.env.PSTACK_PLUGIN_ROOT]
  const config = join(homedir(), '.config/t3-pstack/continuity-install.json')
  if (!existsSync(config))
    return [join(homedir(), '.codex/plugins/cache/t3-pstack/t3-pstack/3.1.2')]
  const { backup } = JSON.parse(read(config))
  return ['codex', 'claude', 'antigravity'].map((host) => join(backup, host))
}

for (const source of originals()) {
  test(`separate worker and parent instructions in ${source}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'poteto-dispatch-'))
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
    for (const folder of ['skills', 'agents'])
      cpSync(join(source, folder), join(root, folder), { recursive: true })
    preparePlaybooks(root)
    const file = (path) => read(join(root, path))
    const original = file(mode + 'SKILL.md')
    prepareDispatch(root)

    const shared = file(mode + 'SKILL.md')
    const parent = file(mode + 'dispatch.md')
    const worker = file(mode + 'worker.md')
    const agent = file('agents/poteto-agent.md')
    assert.ok(shared.startsWith(original.split('# Poteto mode')[0]))
    assert.ok(
      shared.includes(
        original.slice(original.indexOf('## Principles'), original.indexOf('## Subagents')),
      ),
    )
    assert.match(shared, /\[dispatch\.md\]\(dispatch\.md\)/)
    assert.match(agent, /SKILL\.md` in full/)
    assert.match(worker, /handoff ID/)
    assert.match(worker, /registers your assigned linked worktree automatically/)
    assert.doesNotMatch(worker, /PARENT_RECORD_ID|CONTINUITY /)
    for (const doc of [shared, worker, agent]) assert.match(doc, /Skip `dispatch\.md` unless/)
    const leaf = [shared, worker, agent].join('\n')
    for (const instruction of [
      'begin "short goal"',
      'ack PARENT_RECORD_ID',
      'clientRequestId',
      'isolation: "worktree"',
      'The T3 hooks register the worker automatically',
      '## Models',
      '## Subagents',
    ]) {
      assert.ok(parent.includes(instruction), 'Missing parent instruction ' + instruction)
      assert.ok(!leaf.includes(instruction), 'Leaked parent instruction ' + instruction)
    }
    assert.ok(parent.endsWith(original.slice(original.indexOf('## Models'))))
    assert.ok(parent.includes('absolute path to `skills/poteto-mode/SKILL.md`'))
    assert.ok(!parent.includes("this file's absolute path"))

    // Check the whole bundle, including callers outside the installer file list.
    const anchors = new Set(
      Array.from(parent.matchAll(/^#+ (.+)$/gm), ([, title]) =>
        title.toLowerCase().replaceAll(' ', '-'),
      ),
    )
    for (const path of readdirSync(root, { recursive: true })) {
      if (!path.endsWith('.md')) continue
      const doc = file(path)
      assert.doesNotMatch(
        doc,
        /SKILL\.md#(?:models|subagents)|Subagents section|poteto-mode's Dispatch on T3/,
        path,
      )
      for (const [, link, anchor] of doc.matchAll(/\]\(([^()#]*dispatch\.md)(?:#([\w-]+))?\)/g)) {
        assert.equal(resolve(root, dirname(path), link), join(root, mode, 'dispatch.md'), path)
        assert.ok(dispatchFiles.includes(path.replaceAll('\\', '/')), 'Unpublished caller ' + path)
        if (anchor) assert.ok(anchors.has(anchor), path + '#' + anchor)
      }
    }
  })
}
