import assert from 'node:assert/strict'
import { exec, execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { store } from './store.mjs'
import { t3Fixture } from './t3-fixture.mjs'
import { gitFixture } from './git-fixture.mjs'

export const here = dirname(fileURLToPath(import.meta.url))
export const cli = join(here, 'continuity.mjs')
export const providers = ['codex', 'claude', 'antigravity']

export function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'pstack-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const repo = join(home, 'repo')
  const tree = join(home, 'tree')
  for (const dir of [repo, tree, join(home, '.config/t3-pstack')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, '.config/t3-pstack/models.md'), 'feature: pinned/model')
  const t3 = t3Fixture(home)
  // Desktop hooks run outside MXC and do not inherit its command-scope core.hooksPath.
  const env = { ...process.env, ...gitFixture(home), GIT_CONFIG_COUNT: '0', T3CODE_HOME: home, LOCALAPPDATA: home }
  for (const key of ['T3CODE_THREAD_ID', 'XDG_CONFIG_HOME']) delete env[key]
  const state = join(home, '.local/state/t3-pstack/continuity')

  function agent(provider, thread, cwd, extra = {}) {
    const ag = provider === 'antigravity'
    const native = 'native:' + thread
    const names = ag
      ? { shell: 'run_command', edit: 'edit_file', read: 'read_file' }
      : { shell: 'Bash', edit: 'Edit', read: 'Read' }
    async function call(tool, args = {}) {
      const payload = ag
        ? { hookEventName: 'PreToolUse', conversationId: native, cwd, workspacePaths: [cwd], toolCall: { name: tool, args } }
        : { hook_event_name: 'PreToolUse', session_id: native, tool_name: tool, tool_input: args, cwd }
      const run = promisify(execFile)(process.execPath, [join(here, 'pretool.mjs'), provider], {
        env: extra.session_id ? { ...env, T3CODE_THREAD_ID: thread } : env,
        cwd,
        windowsHide: true,
      })
      run.child.stdin.end(JSON.stringify({ ...payload, ...extra }))
      const reply = JSON.parse((await run).stdout)
      return reply.reason ?? reply.hookSpecificOutput?.permissionDecisionReason ?? null
    }
    const check = (command) => call(names.shell, ag ? { CommandLine: command } : { command })
    return {
      call,
      check,
      edit: () => call(names.edit, ag ? { Path: join(cwd, 'file') } : { file_path: join(cwd, 'file') }),
      read: () => call(names.read, { [ag ? 'Path' : 'file_path']: join(cwd, 'file') }),
      dispatch: () => call('mcp__t3-code__delegate_task', {
        task: 'x', clientRequestId: 'job', role: 'implementation', isolation: 'worktree',
      }),
      async run(...words) {
        const command = `node --no-warnings "${cli}" ` + words.map((word) => `"${word}"`).join(' ')
        assert.equal(await check(command), null)
        const { stdout } = await promisify(exec)(command, {
          cwd,
          env: { ...env, T3CODE_THREAD_ID: thread },
          windowsHide: true,
        })
        return JSON.parse(stdout)
      },
    }
  }

  async function parent(provider = 'codex') {
    t3.open('p')
    t3.turn('p')
    const main = agent(provider, 'p', repo)
    const { active } = await main.run('begin', 'ship it')
    function child(thread, cwd = repo, role = 'feature') {
      t3.delegate('p', thread, `Act as a worker.\nCONTINUITY p ${active.id} ${role}\nGoal: build`)
      const worker = agent(provider, thread, cwd)
      worker.register = async (...access) =>
        (await worker.run('worker', 'p', active.id, role, 'build', cwd, ...access)).active
      return worker
    }
    return { main, id: active.id, child }
  }
  const record = (thread) => store(state, thread).read()
  return { t3, home, repo, tree, state, agent, parent, record, env }
}

export function init(cwd) {
  const home = dirname(cwd)
  const env = { ...process.env, ...gitFixture(home, cwd) }
  const git = (...args) => {
    if (args[0] === 'worktree' && args[1] === 'add') gitFixture(home, args[2] === '--detach' ? args[3] : args[4])
    return execFileSync('git', args, { cwd, env, stdio: 'pipe', windowsHide: true })
  }
  git('init', '-b', 'main')
  git('-c', 'user.name=Test', '-c', 'user.email=local@example.org', 'commit', '--allow-empty', '-m', 'base')
  return git
}

export function testRuntime(home) {
  const install = join(home, 'Programs/T3WorkerSandbox')
  const id = '1234567890abcdef'
  const root = join(install, 'releases/pstack-' + id)
  for (const dir of [join(install, 'ops'), join(root, 'bin'), join(root, 'sandbox')])
    mkdirSync(dir, { recursive: true })
  writeFileSync(join(install, 'ops/pstack-release.txt'), id)
  copyFileSync(process.execPath, join(root, 'bin/node.exe'))
  writeFileSync(join(root, 'sandbox/desktop.mjs'), `
    import { spawnSync } from 'node:child_process'
    export function verify({ cwd }, [, ...args]) {
      if (process.env.INTERRUPT_RUN) throw Error('interrupted')
      delete process.env.NODE_TEST_CONTEXT
      const { stdout, stderr, status } = spawnSync(process.execPath, ['--test-reporter=tap', ...args], { cwd, encoding: 'utf8' })
      return { stdout, stderr, exitCode: status }
    }
  `)
}
