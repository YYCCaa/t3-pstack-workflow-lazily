import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, realpathSync, mkdirSync } from 'node:fs'
import { store } from './store.mjs'
import { approve, guard } from './guard.mjs'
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
  const check = (input) => guard(child, input, { assigned })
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
    const merge = ag
      ? { ...input, toolCall: { name: 'run_command', args: { CommandLine: 'gh pr merge 7' } } }
      : { ...input, ...shell('gh pr merge 7', cwd) }
    assert.deepEqual(invoke(p, merge), {})
    assert.deepEqual(invoke(p, ag
      ? { ...input, toolCall: { name: 'pull_request_merge', args: {} } }
      : { ...input, tool_name: 'pull_request_merge', tool_input: {} }), {})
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
