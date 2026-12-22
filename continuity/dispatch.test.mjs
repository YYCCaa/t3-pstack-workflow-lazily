// test-environment: mxc
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { dispatchFiles } from './dispatch.mjs'

const read = (path) => readFileSync(path, 'utf8')
const mode = 'skills/poteto-mode/'
test('packaged worker and parent instructions stay separate', () => {
  const root = join(import.meta.dirname, '../plugin')
  const file = path => read(join(root, path))
  const shared = file(mode + 'SKILL.md')
  const parent = file(mode + 'dispatch.md')
  const worker = file(mode + 'worker.md')
  const agent = file('agents/poteto-agent.md')
  assert.match(shared, /## Principles/)
  assert.match(shared, /\[dispatch\.md\]\(dispatch\.md\)/)
  assert.match(agent, /SKILL\.md` in full/)
  assert.match(worker, /handoff ID/)
  assert.match(worker, /first run .* worker` alone with no extra arguments/)
  assert.doesNotMatch(worker, /MAIN_RECORD_ID|CONTINUITY /)
  for (const doc of [shared, worker, agent]) assert.match(doc, /Skip `dispatch\.md` unless/)
  const leaf = [shared, worker, agent].join('\n')
  for (const instruction of [
    'begin "short goal"',
    'ack MAIN_RECORD_ID CHILD_RECORD_ID',
    'clientRequestId',
    'isolation: "worktree"',
    'as the first tool call',
    '## Models',
    '## Subagents',
  ]) {
    assert.ok(parent.includes(instruction), 'Missing parent instruction ' + instruction)
    assert.ok(!leaf.includes(instruction), 'Leaked parent instruction ' + instruction)
  }
  assert.match(parent, /## Models/)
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
