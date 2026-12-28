import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { files, manifests, prepare, publishFiles } from './prepare.mjs'
import { removed } from './playbooks.mjs'
import { snapshot, tracked } from './snapshot.mjs'
import { verifyProfile } from './verify-profile.mjs'

const config = join(homedir(), '.config/t3-pstack/continuity-install.json')
const originals = existsSync(config) && JSON.parse(readFileSync(config, 'utf8')).backup

function checkMainWorkflow(dir) {
  const skill = (name) => readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8')
  const mode = (file) => readFileSync(join(dir, 'skills/poteto-mode', file + '.md'), 'utf8')
  const book = (name) => mode('playbooks/' + name)
  const root = '.audit/poteto/<active-main-record-id>/'
  const parent = mode('dispatch')
  assert.ok(parent.split('`begin`')[0].includes('node "<plugin root>/hooks/continuity.mjs"'))
  assert.ok(book('landing').includes('git diff refs/heads/SOURCE...HEAD'))
  assert.ok(parent.includes(root))
  assert.equal(book('landing'), readFileSync(new URL('landing.md', import.meta.url), 'utf8'))
  assert.deepEqual(readFileSync(join(dir, 'hooks/landing.mjs')), readFileSync(new URL('landing.mjs', import.meta.url)))
  assert.match(skill('poteto-mode'), /Eval, Landing,/)
  for (const name of ['feature', 'visual-parity', 'authoring-a-skill', 'bug-fix', 'refactoring', 'perf-issue', 'hillclimb',
    'autopilot-full', 'autopilot-stack']) assert.match(book(name), /Landing/, name)
  for (const doc of [parent, mode('worker'), skill('automate-me'), skill('poteto-help')]) assert.match(doc, /Landing/)
  for (const path of ['plan.md', 'decisions.tsv', 'resume.md', 'evidence/', 'scratch/'])
    assert.ok(parent.includes('`' + path + '`'), path)
  assert.match(skill('poteto-mode'), /until the user ends Poteto mode/)
  for (const doc of [parent, skill('poteto-mode')]) {
    assert.match(doc.slice(0, 1000), /off` argument.*Do not run `begin`.*one sentence/)
    assert.match(doc, /exact `offCommand`.*first reply/)
  }
  assert.match(parent, /\/t3-pstack:poteto-mode off THREAD_ID/)
  assert.match(parent, /For a new goal, resolve unfinished workers/)
  assert.match(book('prototype'), /Delegate script probes/)
  assert.doesNotMatch(parent, /finish its ID|before replying|disposable probes/)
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
  assert.match(parent, /not a Git checkout/)
  assert.match(parent, /question tool.*source BRANCH/)
  assert.match(parent, /Antigravity.*wait for the user/)
  assert.match(parent, /branches\/<name>\//)
  assert.match(parent, /Never choose for them/)
  assert.match(parent, /registration.*info\/exclude/i)
  assert.doesNotMatch(parent, /Keep the directory ignored/)
  assert.doesNotMatch(skill('arena'), /T3 makes an isolated worktree/)
  assert.match(mode('worker'), /home in `active.cwd`/)
  assert.doesNotMatch(parent + skill('swarm') + book('autopilot-full'), /isolation: "worktree"/)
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
  assert.match(book('autopilot-full'), /neither committed nor returned evidence for the trail/)
  assert.doesNotMatch(book('autopilot-full'), /owner record it|written a trail row/)
  for (const name of ['fix-merge-conflicts', 'deslop'])
    assert.match(skill(name), /Under Poteto, the main chat delegates .*Standalone use is unchanged/)
  assert.match(book('authoring-a-skill'), /Delegate skill authoring/)
  assert.match(book('worktree-cleanup'), /clean REPO ABSOLUTE_TARGET.*git worktree remove/)
}

for (const [host, manifest] of Object.entries(manifests)) {
  test(
    `${host}: the staged plugin passes the installation probes`,
    { skip: !originals },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'poteto-profile-'))
      t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
      cpSync(join(originals, host), dir, { recursive: true })
      prepare(host, dir)
      checkMainWorkflow(dir)
      for (const entry of readdirSync(join(originals, host), { recursive: true, withFileTypes: true })) {
        const name = relative(join(originals, host), join(entry.parentPath, entry.name)).replaceAll('\\', '/')
        if (entry.isFile()) assert.equal(existsSync(join(dir, name)), !removed.includes(name), name)
      }
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        if (entry.isDirectory()) assert.ok(readdirSync(path).length, 'Empty folder ' + path)
        else if (entry.name.endsWith('.md')) {
          const text = readFileSync(path, 'utf8')
          if (!path.includes('licenses'))
            assert.doesNotMatch(text, /fix-ci|get-pr-comments|make-pr-easy|watch-pr|bugbot-triage|opening-a-pr|babysit|shipping\.md/i, path)
          for (const [, link] of text.matchAll(/\]\((?!https?:|#)([^)#\s]+\.md)/g))
            assert.ok(existsSync(join(entry.parentPath, link)), path + ' links to missing ' + link)
        }
      }
      for (const entry of readdirSync(dir, { recursive: true })) {
        const name = entry.replaceAll('\\', '/')
        if (!name.endsWith('.md')) continue
        const original = join(originals, host, name)
        if (!existsSync(original) || !readFileSync(original).equals(readFileSync(join(dir, name))))
          assert.ok(files.has(name), 'Missing from publish and restore manifest ' + name)
      }
      await verifyProfile(host, dir, manifest)
    },
  )
}

test('installing and restoring only changes the published files', { skip: !originals }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'poteto-publish-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const [staged, live] = ['staged', 'live'].map((name) => join(root, name))
  for (const dir of [staged, live]) cpSync(join(originals, 'codex'), dir, { recursive: true })
  prepare('codex', staged)
  const list = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name)
    return [relative(dir, path), entry.isFile() ? readFileSync(path, 'base64') : 'folder']
  }).sort())
  const names = [...files, manifests.codex]
  for (const from of [staged, staged, join(originals, 'codex')]) {
    publishFiles(from, live, names, rmSync)
    assert.deepEqual(list(live), list(from))
  }
})

test('the tracked plugin and profiles are the current build', { skip: !originals }, () => {
  const wanted = snapshot(originals), found = tracked()
  const text = (body) => body?.toString('latin1').replaceAll('\r\n', '\n')
  const stale = [...new Set([...wanted.keys(), ...found.keys()])].filter((name) => text(wanted.get(name)) !== text(found.get(name)))
  assert.deepEqual(stale, [], 'Run node continuity/snapshot.mjs')
})
