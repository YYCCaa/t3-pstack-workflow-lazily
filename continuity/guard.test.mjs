import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { store } from './store.mjs'
import { approve, guard, attest } from './guard.mjs'
import { fileURLToPath } from 'node:url'

const shell = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd })
function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'pstack-guard-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const dir = join(home, '.local/state/t3-pstack/continuity')
  const s = store(dir, 'parent')
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const main = s.begin({ goal: 'test', cwd })
  return { s, cwd, dir, home, main }
}

test('one approval covers exactly one command for five minutes', (t) => {
  const { s, cwd } = fixture(t)
  const run = (cmd = 'terraform destroy') => guard(s, shell(cmd, cwd))
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  run('git status')
  assert.throws(() => run(), /approve pstack/)
  const accept = () => assert.ok(approve(s, 'approve pstack ' + s.read().gate.pending.code))
  assert.equal(approve(s, 'be autonomous'), false)
  accept()
  assert.throws(() => run('terraform apply'), /approve pstack/)
  accept()
  now += 300001
  assert.throws(() => run('terraform apply'), /approve pstack/)
  accept()
  run('terraform apply')
  assert.throws(() => run('terraform apply'), /approve pstack/)
  assert.throws(() => run('git push --force-with-lease origin main'), /explicit branch/)
  assert.throws(
    () =>
      run('git push --force-with-lease=refs/heads/a:' + 'a'.repeat(40) + ' origin HEAD:refs/heads/b'),
    /matching branches/,
  )
  assert.throws(() => run('git worktree remove --force fake'), /absolute_path/i)
  assert.throws(
    () => guard(s, { tool_name: 'apply_patch', tool_input: { command: '*** Delete File: file' }, cwd }),
    /approve/,
  )
})

test('worker lease fences the parent and expires on parent interruption', (t) => {
  const { s, cwd, dir, main } = fixture(t)
  const child = store(dir, 'child')
  child.begin({
    kind: 'worker',
    role: 'feature',
    parentThread: 'parent',
    parentId: main.id,
    goal: 'g',
    cwd,
  })
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'x' }, cwd }
  assert.throws(() => guard(s, edit), /leased/)
  const assigned = { parent: 'parent', task: main, brief: { id: main.id, role: 'feature' }, worktreePath: null }
  const check = (input) => guard(child, input, undefined, { assigned })
  check(edit)
  assert.throws(() => check(shell('git status', dir)), /outside/)
  assert.throws(() => check({ ...edit, tool_input: { file_path: join(dir, 'x') } }), /outside/)
  assert.throws(
    () =>
      check({
        tool_name: 'apply_patch',
        cwd,
        tool_input: { command: '*** Add File: ../outside' },
      }),
    /outside/,
  )
  s.finish(main.id)
  assert.throws(() => guard(child, edit), /revoked/)
})

test('all three provider hook formats deny a dangerous call and leave ordinary chats alone', (t) => {
  const { home, cwd, s } = fixture(t)
  const invoke = (provider, input, thread = 'parent', entry = 'pretool.mjs') => {
    const env = {
      ...process.env,
      USERPROFILE: home,
      HOME: home,
      T3CODE_HOME: home,
      T3CODE_THREAD_ID: thread,
    }
    const args = [
      fileURLToPath(new URL(entry, import.meta.url)),
      ...(entry === 'pretool.mjs' ? [] : ['hook']),
      provider,
    ]
    const result = execFileSync(process.execPath, args, {
      env,
      cwd,
      encoding: 'utf8',
      input: JSON.stringify(input),
      windowsHide: true,
    })
    return JSON.parse(result || '{}')
  }
  for (const p of ['codex', 'claude', 'antigravity']) {
    const ag = p === 'antigravity'
    const input = ag
      ? {
          hookEventName: 'PreToolUse',
          toolCall: { name: 'run_command', args: { CommandLine: 'Remove-Item file' } },
          cwd,
        }
      : { hook_event_name: 'PreToolUse', ...shell('Remove-Item file', cwd) }
    const reply = invoke(p, input)
    assert.equal(ag ? reply.decision : reply.hookSpecificOutput?.permissionDecision, 'deny')
    assert.deepEqual(invoke(p, input, 'idle'), {})
    const prompt = 'approve pstack ' + s.read().gate.pending.code
    invoke(
      p,
      ag
        ? { hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: prompt }
        : { hook_event_name: 'UserPromptSubmit', prompt },
      'parent',
      'continuity.mjs',
    )
    assert.deepEqual(invoke(p, input), {})
  }
})

test('only a clean separate verifier can attest the exact repository, PR, base and head', (t) => {
  const { s, cwd, dir, home, main } = fixture(t)
  const work = join(home, 'verifier')
  const git = (...args) =>
    execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', 'https://github.com/fixture/repo.git')
  const commit = () =>
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    )
  commit()
  const base = git('rev-parse', 'HEAD')
  commit()
  const head = git('rev-parse', 'HEAD')
  git('worktree', 'add', '-q', '--detach', work, head)
  const child = store(dir, 'child')
  const worker = child.begin({
    kind: 'worker',
    role: 'verifier',
    parentThread: 'parent',
    parentId: main.id,
    goal: 'verify',
    cwd: work,
  })
  const record = (verdict) =>
    attest(child, s, worker.id, ['fixture/repo', '7', 'main', head, base, verdict])
  const cmd = shell('gh pr merge 7 --repo fixture/repo --squash --match-head-commit ' + head, cwd)
  const run = (facts = {}) =>
    guard(s, cmd, () => ({
      state: 'OPEN',
      isDraft: false,
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      headRefOid: head,
      baseRefName: 'main',
      baseRefOid: base,
      ...facts,
    }))
  assert.throws(() => run(), /receipt/)
  record('FAIL')
  assert.throws(() => run(), /receipt/)
  record('PASS')
  assert.throws(() => run({ headRefOid: base }), /exact/)
  assert.throws(() => run({ baseRefOid: head }), /exact/)
  assert.throws(() => run({ baseRefName: 'parent' }), /destination/)
  assert.throws(() => run(), /approve pstack/)
  approve(s, 'approve pstack ' + s.read().gate.pending.code)
  run()
  writeFileSync(join(work, 'dirty'), 'x')
  assert.throws(() => record('PASS'), /clean/)
})
