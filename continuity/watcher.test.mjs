import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { prepareWatcher, watcherFiles } from './watcher.mjs'

// An installed overlay already contains the patch. Use the installer's original when available.
const config = join(homedir(), '.config/t3-pstack/continuity-install.json')
const original =
  process.env.PSTACK_PLUGIN_ROOT ??
  (existsSync(config)
    ? join(JSON.parse(readFileSync(config, 'utf8')).backup, 'codex')
    : join(homedir(), '.codex/plugins/cache/t3-pstack/t3-pstack/3.1.2'))
const watch = 'skills/poteto-mode/scripts/watch-pr'
const temp = mkdtempSync(join(tmpdir(), 'watcher-'))
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }))
function fixture(name) {
  const root = join(temp, name)
  cpSync(join(original, watch), join(root, watch), { recursive: true })
  return root
}
const stage = fixture('patched')
prepareWatcher(stage)
const load = (name) => import(pathToFileURL(join(stage, watch, name + '.ts')))
const { fakeReader, pendingCheck, passingCheck, failedCheck } = await load('fakes.test-helper')
const { ChecksUnavailable, parsePullRequest } = await load('github')
const {
  readSnapshot,
  classifyPr,
  runSimple,
  runQueued,
  createQueueState,
  applyQueueSnapshot,
  evaluateQueue,
} = await load('policy')

const context = { owner: 'fixture', repo: 'repo', number: 1 }
const options = {
  interval: 10,
  sweepInterval: 300,
  timeout: 120,
  maxQueryErrors: 2,
  allowDraft: false,
  settle: 0,
}
const read = (reader, pendingHistory = 'include') =>
  readSnapshot({ reader, context, allowDraft: false, pendingHistory })
const head = (oid, state = 'SUCCESS') => ({ oid, state })
const mergeCommitOid = 'a'.repeat(40)
const merged = {
  state: 'MERGED',
  mergedAt: '2026-01-01T00:00:00Z',
  baseRefName: 'main',
  mergeCommitOid,
}
function runner(reader, contexts = [context]) {
  let now = 0
  const events = []
  const clock = {
    now: () => now,
    observedAt: () => new Date(now * 1000).toISOString(),
    sleep: async (seconds) => {
      now += seconds
    },
  }
  return {
    events,
    contexts,
    dependencies: { reader, clock, emit: (event) => events.push(event) },
    options: { ...options, expectedBase: 'main' },
  }
}

test('a drifted input aborts before any staged file is changed', () => {
  const root = fixture('drift')
  const first = join(root, watcherFiles[0])
  const before = readFileSync(first)
  writeFileSync(join(root, watcherFiles.at(-1)), 'newer version')
  assert.throws(() => prepareWatcher(root), assert.AssertionError)
  assert.deepEqual(readFileSync(first), before)
})

test('only the latest rollup for the requested head can support clean CI', async () => {
  const reader = (commitRollups) => fakeReader({ facts: { headRefOid: 'A' }, commitRollups })
  const row = await read(reader([head('old'), head('A')]))
  assert.equal(classifyPr(row).kind, 'ready')
  assert.equal(row.ci.hadPreviousPassingCi, true)
  for (const commits of [[], [head('B')], [head('A'), head('B')]])
    await assert.rejects(read(reader(commits)), ChecksUnavailable)
  for (const state of [null, 'FAILURE', 'ERROR', 'EXPECTED', 'PENDING'])
    await assert.rejects(read(reader([head('A', state)])), ChecksUnavailable)
  await assert.rejects(read(fakeReader({ facts: { headRefOid: null } })), ChecksUnavailable)
})

test('a passing unbound list cannot hide a failure or drift on a later page', async () => {
  const first = { oid: 'head', checks: [passingCheck()], endCursor: 'next' }
  const withLast = (last) => fakeReader({ rollupPages: [first, last] })
  const failed = await read(withLast({ oid: 'head', checks: [failedCheck()], endCursor: null }))
  assert.equal(classifyPr(failed).blocker.kind, 'failing-checks')
  for (const last of [
    { oid: 'other', checks: [passingCheck()], endCursor: null },
    { oid: 'head', kind: 'no-rollup' },
    { oid: 'other', checks: [pendingCheck()], endCursor: null },
  ])
    await assert.rejects(read(withLast(last), 'omit'), ChecksUnavailable)
})

test('a no-checks verdict needs matching head evidence even with no history', async () => {
  const none = (oid, commitRollups) =>
    fakeReader({
      fastPath: { kind: 'none-reported' },
      rollupPages: [{ oid, kind: 'no-rollup' }],
      commitRollups,
    })
  const current = [head('head', null)]
  assert.equal(classifyPr(await read(none('head', current))).kind, 'ready')
  await assert.rejects(read(none('other', current)), ChecksUnavailable)
  for (const commits of [[], [head('other', null)], [head('head')]])
    await assert.rejects(read(none('head', commits)), ChecksUnavailable)
})

test('head movement retries the entire read before publishing status or readiness', async () => {
  for (const mode of ['single', 'stack'])
    for (const statusOnly of [false, true]) {
      const reader = fakeReader()
      const facts = await reader.pullRequest(context)
      let oid = 'old'
      reader.pullRequest = async () => ({ ...facts, headRefOid: oid })
      reader.checkRollupPage = async () => ({ oid, checks: [passingCheck()], endCursor: null })
      reader.commitRollups = async () => {
        const history = [head(oid)]
        oid = 'new'
        return history
      }
      const args = runner(reader)
      const result = await runSimple({ ...args, mode, statusOnly })
      assert.equal(args.events[0].kind, 'RETRY')
      assert.equal(result.kind, statusOnly ? 'STATUS' : 'READY')
      if (statusOnly) assert.equal(result.rows[0].facts.headRefOid, 'new')
      else if (mode === 'single') assert.equal(result.scope.pr.proof.headRefOid, 'new')
      else assert.equal(result.scope.prs[0].proof.headRefOid, 'new')
    }
})

test('later stack reads cannot publish stale earlier rows or reset the retry budget', async () => {
  for (const mode of ['stack', 'queued-stack']) {
    const reader = fakeReader()
    const facts = await reader.pullRequest(context)
    let revision = 0
    const oid = (pr) => (pr.number === 1 ? String(revision) : 'top')
    reader.pullRequest = async (pr) => {
      if (pr.number === 2) revision++
      return { ...facts, context: pr, headRefOid: oid(pr) }
    }
    reader.commitRollups = async (pr) => [head(oid(pr))]
    reader.checkRollupPage = async (pr) => ({ oid: oid(pr), checks: [passingCheck()], endCursor: null })
    const args = runner(reader, [context, { ...context, number: 2 }])
    const result =
      mode === 'stack' ? await runSimple({ ...args, mode, statusOnly: false }) : await runQueued(args)
    assert.equal(result.kind, 'BLOCKER')
    assert.equal(result.blocker.failures, 2)
    assert.deepEqual(
      args.events.map((event) => event.kind),
      mode === 'stack' ? ['RETRY'] : ['QUEUE', 'RETRY'],
    )
  }
})

test('a persistent mismatch exhausts the retry budget without publishing a clean row', async () => {
  const args = runner(fakeReader({ commitRollups: [head('other')] }))
  const result = await runQueued(args)
  assert.deepEqual(
    args.events.map((event) => event.kind),
    ['QUEUE', 'RETRY'],
  )
  assert.equal(result.kind, 'BLOCKER')
  assert.equal(result.blocker.failure.kind, 'checks-unavailable')
})

test('queue completion records the actual base and merge commit from GitHub', async () => {
  const facts = await fakeReader({ facts: merged }).pullRequest(context)
  const parsed = parsePullRequest({ ...facts, mergeCommit: { oid: mergeCommitOid } }, context)
  const result = await runQueued(runner(fakeReader({ facts: parsed })))
  assert.equal(result.kind, 'COMPLETE')
  assert.equal(result.merged[0].baseRefName, 'main')
  assert.equal(result.merged[0].mergeCommitOid, mergeCommitOid)
})

test('queue evaluation cannot complete without an explicit matching target', async () => {
  const snapshot = await read(fakeReader({ facts: merged }))
  const { state } = applyQueueSnapshot(createQueueState([context], 0), snapshot, 0, options)
  for (const expectedBase of [undefined, '', 'parent'])
    assert.equal(evaluateQueue(state, 0, { ...options, expectedBase }).kind, 'blocker')
  assert.equal(evaluateQueue(state, 0, { ...options, expectedBase: 'main' }).kind, 'complete')
})

test('unverified merges block queued status and progress before any success output', async () => {
  for (const change of [
    { baseRefName: 'parent' },
    { mergeCommitOid: null },
    { mergeCommitOid: 'abcd' },
    { mergeCommitOid: '0'.repeat(40) },
    { mergedAt: null },
  ]) {
    const args = runner(fakeReader({ facts: { ...merged, ...change } }))
    const status = await runSimple({ ...args, mode: 'queued-stack', statusOnly: true })
    const result = await runQueued(args)
    for (const verdict of [status, result]) {
      assert.equal(verdict.kind, 'BLOCKER')
      assert.equal(verdict.exitCode, 6)
      assert.equal(verdict.blocker.reason, change.baseRefName ? 'unexpected-base' : 'unverified-merge')
    }
    assert.deepEqual(
      args.events.map((event) => event.kind),
      ['QUEUE'],
    )
  }
})
