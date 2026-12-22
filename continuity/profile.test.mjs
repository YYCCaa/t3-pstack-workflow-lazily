// test-environment: mxc
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { manifests } from './prepare.mjs'
import { verifyProfile } from './verify-profile.mjs'

function checkMainWorkflow(dir) {
  const skill = (name) => readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8')
  const mode = (file) => readFileSync(join(dir, 'skills/poteto-mode', file + '.md'), 'utf8')
  const book = (name) => mode('playbooks/' + name)
  const root = '.audit/poteto/<active-main-record-id>/'
  const parent = mode('dispatch')
  assert.ok(parent.includes(root))
  for (const path of ['plan.md', 'decisions.tsv', 'resume.md', 'evidence/', 'scratch/'])
    assert.ok(parent.includes('`' + path + '`'), path)
  assert.match(parent, /even a one-line review fix/)
  assert.match(parent, /only for orchestration/)
  assert.match(parent, /phases and the progress tracker/)
  assert.match(parent, /captures, traces and verification results/)
  assert.match(parent, /builds or tests that write elsewhere/)
  assert.match(parent, /Never mutate Git directly/)
  assert.match(parent, /checkpoint.*at milestones/)
  assert.match(parent, /Save your own progress directly with `checkpoint`.*Never delegate this save/)
  assert.ok(parent.includes(root + 'checkpoint.json'))
  assert.ok(mode('worker').includes('.audit/poteto/<worker-record-id>/checkpoint.json'))
  assert.match(parent, /host assigns separate worktrees/)
  assert.doesNotMatch(parent, /too small to brief|in-thread:|git reset --hard/)
  assert.match(mode('worker'), /Only an implementation worker may request/)
  assert.match(skill('poteto-mode'), /task tool first.*Without one/)
  assert.doesNotMatch(skill('poteto-mode'), /task-slug/)
  for (const [doc, path] of [
    [skill('poteto-mode'), 'plan.md'],
    [book('multi-phase-plan'), 'plan.md'],
    [book('hillclimb'), 'decisions.tsv'],
    [book('autopilot-full'), 'decisions.tsv'],
    [skill('show-me-your-work'), 'decisions.tsv'],
    [book('pause-safely'), 'resume.md'],
    [book('session-pickup'), 'resume.md'],
    [book('prototype'), 'scratch/'],
    [skill('control-ui'), 'evidence/'],
  ])
    assert.ok(doc.includes(root + path), path)
  assert.doesNotMatch(
    book('hillclimb') + book('pause-safely') + book('autopilot-full'),
    /decision\.tsv|\/tmp\/|XDG_STATE_HOME/,
  )
  assert.match(skill('no-comments'), /delegate even trivial/)
  assert.match(skill('arena'), /delegate integration and every graft/)
  assert.match(skill('interrogate'), /delegate reviewer worktree copies/)
  assert.match(skill('show-me-your-work'), /Outside Poteto, commit it only/)
  assert.match(book('autopilot-full'), /owner to return the missing evidence.*main chat appends the trail row/)
  assert.match(book('autopilot-full'), /neither pushed nor returned evidence for the trail/)
  assert.doesNotMatch(book('autopilot-full'), /owner record it|written a trail row/)
  for (const name of ['autopilot-full', 'autopilot-stack', 'autonomous-run', 'bug-fix'])
    assert.doesNotMatch(book(name), /schedule_task|delete_scheduled_task/)
  for (const name of ['fix-ci', 'fix-merge-conflicts', 'deslop'])
    assert.match(skill(name), /Under Poteto, the main chat delegates .*Standalone use is unchanged/)
  assert.match(book('authoring-a-skill'), /Delegate skill authoring/)
  assert.match(book('babysit'), /delegate real fixes/)
  assert.match(book('babysit'), /Never rebase, retarget, or force-push/)
  assert.match(book('shipping'), /independent `review` or `test` worker/)
  assert.match(book('shipping'), /Only the parent.*pull_request_merge.*squash.*expectedHeadSha/)
  assert.match(book('shipping'), /delegate.*branch publication.*force-pushes to the operator/)
  assert.match(book('shipping'), /retarget.*implementation worker.*`require` again/)
  assert.match(book('worktree-cleanup'), /clean REPO ABSOLUTE_TARGET.*Only the operator removes worktrees/)
}

for (const [host, manifest] of Object.entries(manifests)) {
  test(host + ': the packaged plugin passes the installation probes', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'poteto-profile-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    cpSync(join(import.meta.dirname, '../plugin'), dir, { recursive: true })
    if (host !== 'codex') {
      for (const profile of ['shared', host])
        cpSync(join(import.meta.dirname, '../profiles', profile), dir, { recursive: true })
    }
    checkMainWorkflow(dir)
    await verifyProfile(host, dir, manifest)
  })
}
