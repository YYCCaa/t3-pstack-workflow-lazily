import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { t3Fixture } from './t3-fixture.mjs'
import { gitFixture } from './git-fixture.mjs'

export async function verifyProfile(host, dir, manifest) {
  const json = JSON.parse(readFileSync(join(dir, manifest), 'utf8'))
  const ag = host === 'antigravity'
  const groups = (ag ? json['t3-pstack'] : json.hooks).PreToolUse
  const handlers = groups.filter((group) =>
    (group.hooks ?? [group]).some((entry) => entry.command?.includes('pretool.mjs')),
  )
  assert.equal(handlers.length, 1, 'Expected exactly one safety hook')
  const path = ag ? './hooks/pretool.mjs' : '"${CLAUDE_PLUGIN_ROOT}/hooks/pretool.mjs"'
  const pre = { type: 'command', command: 'node --no-warnings ' + path + ' ' + host }
  if (host === 'codex') pre.commandWindows = pre.command
  assert.deepEqual(handlers[0], ag ? { matcher: '*', hooks: [pre] } : { hooks: [pre] })
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'pstack-verify-'))
  try {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      T3CODE_HOME: home,
      T3CODE_THREAD_ID: randomUUID(),
    }
    const { store } = await import(pathToFileURL(join(dir, 'hooks/store.mjs')))
    const session = store(join(home, '.local/state/t3-pstack/continuity'), env.T3CODE_THREAD_ID)
    const repo = join(home, 'repo')
    const tree = join(home, 'worker')
    const reviewTree = join(home, 'review')
    Object.assign(env, gitFixture(home, repo, tree, reviewTree))
    const git = (...args) => execFileSync('git', args, { env, windowsHide: true, stdio: 'pipe' })
    git('init', '-b', 'main', repo)
    git('-C', repo, '-c', 'user.name=Test', '-c', 'user.email=local@example.org', 'commit', '--allow-empty', '-m', 'test')
    git('-C', repo, 'worktree', 'add', '-b', 'worker', tree)
    git('-C', repo, 'worktree', 'add', '-b', 'review', reviewTree)
    const run = (command, thread = env.T3CODE_THREAD_ID, cwd = thread === env.T3CODE_THREAD_ID ? repo : tree) => {
      const payload = ag
        ? {
            toolCall:
              typeof command === 'string'
                ? { name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'Probe worker' } }
                : command,
            hookEventName: 'PreToolUse',
            cwd,
            workspacePaths: [cwd],
          }
        : host === 'codex'
          ? { tool_name: 'exec_command', tool_input: { cmd: command, workdir: cwd }, hook_event_name: 'PreToolUse', cwd }
          : { tool_name: 'Bash', tool_input: { command }, hook_event_name: 'PreToolUse', cwd }
      const result = execFileSync(
        process.execPath,
        ['--no-warnings', join(dir, 'hooks/pretool.mjs'), host],
        {
          cwd,
          env: { ...env, T3CODE_THREAD_ID: thread },
          encoding: 'utf8',
          input: JSON.stringify(payload),
          windowsHide: true,
          timeout: 10000,
        },
      )
      return JSON.parse(result)
    }
    const denied = (...call) => {
      const result = run(...call)
      return ag ? result.reason : result.hookSpecificOutput?.permissionDecisionReason
    }
    assert.deepEqual(run('git push --force'), {})
    const t3 = t3Fixture(home)
    t3.open(env.T3CODE_THREAD_ID)
    t3.turn(env.T3CODE_THREAD_ID)
    const main = session.begin({ goal: 'check', cwd: repo })
    const cli = join(dir, 'hooks/continuity.mjs')
    const status = `node "${cli}" verify git status`
    assert.deepEqual(run(status), {})
    assert.deepEqual(run(`node "${cli}" guide dispatch`), {})
    for (const command of ['git status', 'git push --force', 'Remove-Item important.txt', 'Set-Content file text']) {
      const result = run(command)
      assert.equal(ag ? result.decision : result.hookSpecificOutput?.permissionDecision, 'deny')
    }

    const child = t3.desktop(env.T3CODE_THREAD_ID, 'probe', 'implementation', tree, 'check', host)
    const register = (thread, cwd) => {
      assert.equal(denied(`node "${cli}" worker`, thread, cwd), undefined)
      return JSON.parse(execFileSync(process.execPath, [cli, 'worker'], {
        cwd, env: { ...env, T3CODE_THREAD_ID: thread }, windowsHide: true, encoding: 'utf8',
      })).active
    }
    assert.match(denied('git status', child), /Register/)
    assert.deepEqual(session.workers(main.id), [])
    const worker = register(child, tree)
    const [first] = session.workers(main.id)
    assert.equal(first.id, worker.id)
    assert.equal(first.assignmentId, child.replace('thread:', 'node:'))
    assert.equal(first.cwd, tree)
    assert.equal(first.generation, 1)
    assert.equal(denied('npm test', child), undefined)
    assert.deepEqual(session.workers(main.id).map(w => w.id), [first.id])
    const shared = t3.desktop(env.T3CODE_THREAD_ID, 'shared', 'review', null)
    assert.match(denied('git status', shared), /worktree/)
    if (ag) {
      for (const name of ['edit_file', 'write_file']) {
        assert.equal(denied({ name, args: { Path: join(tree, 'file') } }, child), undefined)
        assert.match(denied({ name, args: { Path: cli } }, child), /outside/)
      }
    }

    const review = t3.desktop(env.T3CODE_THREAD_ID, 'review', 'review', reviewTree, 'inspect', host)
    assert.equal(register(review, reviewTree).readOnly, true)
    assert.match(denied('git status', review, reviewTree), /read-only/)
    const inspect = `node "${cli}" read "src/file.mjs"`
    assert.equal(denied(inspect, review, reviewTree), undefined)
    assert.match(denied(inspect + ' > copy', review, reviewTree), /read-only/)
    const artifact = `node "${cli}" artifact checks.txt "Build passed"`
    assert.equal(denied(artifact, review, reviewTree), undefined)
    assert.match(denied(artifact + ' && npm test', review, reviewTree), /read-only/)

    for (let i = 1; i < 12; i++) assert.equal(denied(status), undefined)
    assert.equal(denied(status), undefined)
    assert.equal(denied(`node "${cli}" save ${main.id} "probed" "finish"`), undefined)
    execFileSync(process.execPath, ['--no-warnings', cli, 'save', main.id, 'probed', 'finish'], {
      cwd: repo,
      env,
      windowsHide: true,
      timeout: 10000,
    })
    assert.equal(session.read().done, 'probed')
    assert.deepEqual(run(status), {})
    const scripts = join(dir, 'skills/poteto-mode/scripts/watch-pr')
    const { readSnapshot, createQueueState, applyQueueSnapshot, evaluateQueue } = await import(
      pathToFileURL(join(scripts, 'policy.ts'))
    )
    const { fakeReader } = await import(pathToFileURL(join(scripts, 'fakes.test-helper.ts')))
    const context = { owner: 'fixture', repo: 'test', number: 1 }
    const read = (reader) =>
      readSnapshot({ reader, context, allowDraft: false, pendingHistory: 'include' })
    await assert.rejects(read(fakeReader({ commitRollups: [{ oid: 'other', state: 'SUCCESS' }] })))
    const merged = await read(
      fakeReader({
        facts: {
          state: 'MERGED',
          baseRefName: 'parent',
          mergedAt: '2026-01-01T00:00:00Z',
          mergeCommitOid: 'a'.repeat(40),
        },
      }),
    )
    const opts = { expectedBase: 'main', sweepInterval: 300 }
    const { state } = applyQueueSnapshot(createQueueState([context], 0), merged, 0, opts)
    assert.equal(evaluateQueue(state, 0, opts).kind, 'blocker')
    console.log(host, 'passed isolated registration, ownership, checkpoint, guard and watcher probes')
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
