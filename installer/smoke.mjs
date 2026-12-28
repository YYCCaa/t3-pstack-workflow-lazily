import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { t3Fixture } from '../continuity/t3-fixture.mjs'

const exe = resolve(process.argv[2] || join(tmpdir(), 'T3-Pstack-Setup.exe'))
const repo = dirname(import.meta.dirname)
const home = mkdtempSync(join(tmpdir(), 'pstack smoke '))
const { SystemRoot, PATH, PATHEXT, TEMP, TMP, ComSpec, ProgramFiles } = process.env
const env = { SystemRoot, PATH, PATHEXT, TEMP, TMP, ComSpec, ProgramFiles, HOME: home, USERPROFILE: home,
  LOCALAPPDATA: join(home, 'AppData/Local'), APPDATA: join(home, 'AppData/Roaming') }
const read = path => readFileSync(path, 'utf8')
const json = path => JSON.parse(read(path))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function put(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const root = join(env.LOCALAPPDATA, 'Programs/T3WorkerSandbox')
const desktop = join(home, '.t3/userdata')
const protectedData = join(home, '.t3-mxc/userdata')
const settings = join(desktop, 'settings.json')
const protectedSettings = join(protectedData, 'settings.json')
const codexHome = { name: 'CODEX_HOME', value: join(home, 'work codex'), sensitive: false }
const claudeHome = { name: 'CLAUDE_CONFIG_DIR', value: join(home, 'work claude'), sensitive: false }
const config = join(home, '.codex/config.toml')
const sheet = join(home, '.config/t3-pstack/models.md')
const profile = join('providers/antigravity', sha('antigravity'))
const auth = join(desktop, profile, 'private-token')
const pointer = join(root, 'ops/pstack-release.txt')
const programs = join(env.APPDATA, 'Microsoft/Windows/Start Menu/Programs')

function run(label, failure) {
  console.log(label)
  const result = spawnSync(exe, ['--isolated'], { cwd: home, env, encoding: 'utf8', timeout: 240000, windowsHide: true })
  const output = result.stdout + result.stderr
  if (result.error) throw result.error
  assert.equal(result.status, failure ? 1 : 0, output)
  assert.match(output, failure || /Codex verified \d+ trusted hooks and poteto-mode/)
  if (!failure) assert.match(output, /Setup complete/)
}

try {
  put(join(home, 'isolated-test'), '')
  mkdirSync(env.APPDATA, { recursive: true })
  mkdirSync(env.LOCALAPPDATA, { recursive: true })
  put(settings, JSON.stringify({ preserved: true, providerInstances: {
    codex: { driver: 'codex', config: { launchArgs: '-c history.persistence=none' } },
    workCodex: { driver: 'codex', environment: [codexHome,
      { name: 'OPENAI_API_KEY', value: 'private', sensitive: true }] },
    workClaude: { driver: 'claudeAgent', environment: [claudeHome,
      { name: 'ANTHROPIC_AUTH_TOKEN', value: 'private', sensitive: false }] },
    claudeAgent: { driver: 'claudeAgent', environment: [
      { name: 'CLAUDE_CODE_PLUGIN_DIRS', value: 'D:\\existing', sensitive: false }] },
  } }))
  put(auth, 'sign-in stays here')
  put(config, 'model = "existing"\n[hooks.state.other]\ntrusted_hash = "previous"\n')
  const state = join(home, '.t3-mxc/worker-service.json')
  const started = execFileSync('pwsh.exe', ['-NoProfile', '-Command',
    `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().Ticks.ToString()`],
    { env, encoding: 'utf8', windowsHide: true }).trim()
  const record = { processId: process.pid, started, port: 37731, requestedStop: false }
  const original = [settings, config, auth].map(read)
  put(state, JSON.stringify(record))
  run('Block a running backend before changing files', /finish active assignments/i)
  assert.equal(existsSync(root), false)
  assert.deepEqual([settings, config, auth].map(read), original)
  assert.deepEqual(json(state), record)
  put(state, JSON.stringify({ ...record, started: '1' }))
  run('Install in a temporary home')
  assert.match(read(pointer), /^[a-f0-9]{16}\n$/)
  const release = join(root, 'releases', 'pstack-' + read(pointer).trim())
  const node = join(release, 'bin/node.exe')
  execFileSync('pwsh.exe', ['-NoProfile', '-File', join(repo, 'installer/backend.test.ps1'), release],
    { env, stdio: 'inherit', windowsHide: true })
  const manifest = json(join(release, 'manifest.json'))
  assert.equal(sha(readFileSync(join(release, 'manifest.json'))).slice(0, 16), read(pointer).trim())
  for (const [name, target] of Object.entries(manifest.links))
    assert.equal(realpathSync.native(join(release, name)), join(release, target))
  for (const [name, hash] of Object.entries(manifest.files))
    assert.equal(sha(readFileSync(join(release, name))), hash, name)
  assert.ok(manifest.files['sandbox/artifacts.mjs'])
  assert.ok(manifest.files['sandbox/desktop.mjs'])
  const runtime = read(join(release, 'server/dist/runtimeLayer-BBIp31fs.mjs'))
  assert.ok(runtime.includes('canResumeAfterRestart:!1,idleTimeoutMs:r?2147483647:void 0,providerSession:'))
  assert.equal(read(join(home, '.local/state/t3-pstack/continuity/desktop-workers')), '1\n')
  execFileSync(node, [join(repo, 'scripts/check-deployment.mjs')], { env, stdio: 'inherit' })
  assert.equal(read(auth), 'sign-in stays here')
  assert.equal(realpathSync.native(join(protectedData, profile)), join(desktop, profile))
  assert.ok(existsSync(join(protectedData, 'poteto-mxc/protected-only')))
  const policyPath = join(protectedData, 'poteto-mxc/policy.json')
  const policy = json(policyPath)
  assert.equal(policy.enabled, true)
  assert.equal(policy.agentThreads, undefined)
  const serviceState = read(state)
  const custom = { ...policy, extra: [{ keep: '2026-01-01T00:00:00Z' }] }
  put(policyPath, JSON.stringify(custom))
  for (const action of ['AgentsOn', 'AgentsOn', 'AgentsOff', 'AgentsOff', 'AgentsOn']) {
    const allowed = action === 'AgentsOn'
    const output = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(root, 'ops/serve.ps1'),
      action, '-ProfileDir', dirname(protectedData), '-Release', join(home, 'absent')],
      { env, encoding: 'utf8', windowsHide: true })
    assert.match(output, allowed ? /allowed/i : /disabled/i)
    assert.deepEqual(json(policyPath), { ...custom, agentThreads: allowed })
    assert.equal(read(state), serviceState)
  }
  for (const driver of ['codex', 'claudeAgent', 'antigravity'])
    assert.deepEqual(policy.providers[driver], { driver, verified: true })
  assert.equal(json(settings).preserved, true)
  const protectedInstances = json(protectedSettings).providerInstances
  assert.deepEqual(protectedInstances.workCodex.environment, [codexHome])
  assert.deepEqual(protectedInstances.workClaude.environment, [claudeHome])
  assert.match(read(join(codexHome.value, 'config.toml')), /pre_tool_use:0:0/)
  for (const key of ['workCodex', 'workClaude'])
    assert.deepEqual(policy.providers[key], { driver: json(settings).providerInstances[key].driver, verified: true })
  const { codex, claudeAgent } = json(settings).providerInstances
  assert.equal(codex.config.launchArgs, '-c history.persistence=none -c plugins.t3-pstack@t3-pstack.enabled=true')
  assert.equal(claudeAgent.environment[0].value, 'D:\\existing;' + join(home, '.local/share/t3-pstack/plugin'))
  assert.match(read(config), /trusted_hash = "previous"/)
  assert.match(read(config), /pre_tool_use:0:0/)
  assert.match(read(sheet), /session hook: off/)
  assert.match(read(sheet), /feature, refactoring: inherit-parent/)
  for (const action of ['Start', 'Pair', 'Open'])
    assert.ok(existsSync(join(programs, 'T3 Worker Sandbox - ' + action + '.lnk')))
  assert.ok(read(join(root, 'ops/serve.ps1')).includes('releases\\pstack-' + read(pointer).trim()))

  const test = join(home, 'dedicated.test.mjs')
  copyFileSync(join(repo, 'sandbox/dedicated.test.mjs'), test)
  put(join(home, 'fixture.mjs'), read(join(repo, 'sandbox/fixture.mjs'))
    .replace('./worktree.mjs', pathToFileURL(join(release, 'sandbox/worktree.mjs')).href))
  execFileSync(node, ['--test', test], { env: { ...env, T3_MXC_TEST_RELEASE: release }, stdio: 'inherit' })
  if (process.argv[3] === '--catalog') {
    console.log('Verify signed-in models against the isolated installation policy')
    execFileSync(node, [join(repo, 'scripts/verify-worker-catalog.mjs'), policyPath], { stdio: 'inherit' })
  }

  const before = [settings, config, pointer, protectedSettings].map(read)
  protectedInstances.workClaude.config = { homePath: join(home, 'other') }
  put(protectedSettings, JSON.stringify({ providerInstances: protectedInstances }))
  run('Reject a conflicting protected account', /Conflicting CLAUDE_CONFIG_DIR.*workClaude/)
  assert.deepEqual(json(protectedSettings).providerInstances, protectedInstances)
  put(protectedSettings, before[3])
  put(sheet, 'personal assignment\nsession hook: off\n')
  run('Repeat install')
  assert.deepEqual([settings, config, pointer, protectedSettings].map(read), before)
  assert.equal(read(sheet), 'personal assignment\nsession hook: off\n')

  const old = join(home, '.local/share/t3-pstack/plugin/README.md')
  put(old, 'older plugin')
  put(pointer, '0000000000000000\n')
  run('Upgrade an older deployment')
  assert.equal(json(policyPath).agentThreads, true)
  assert.deepEqual([settings, config, pointer, protectedSettings].map(read), before)
  assert.equal(read(old), read(join(repo, 'plugin/README.md')))
  const backups = join(root, 'backups')
  const saved = readdirSync(backups).flatMap(dir => json(join(backups, dir, 'changes.json')))
  assert.ok(saved.some(x => x.path === pointer && x.old && read(x.old) === '0000000000000000\n'))
  assert.ok(saved.some(x => x.path === dirname(old) && x.old && read(join(x.old, 'README.md')) === 'older plugin'))

  put(old, 'restore after error')
  const outside = join(home, 'unexpected')
  mkdirSync(outside)
  rmSync(pointer)
  symlinkSync(outside, pointer, 'junction')
  run('Reject redirected release pointer and roll back prior changes', /Redirected path/)
  assert.equal(read(old), 'restore after error')
  assert.deepEqual(readdirSync(outside), [])
  assert.equal(read(auth), 'sign-in stays here')
  assert.deepEqual([settings, config].map(read), before.slice(0, 2))
  rmSync(pointer)
  env.PATH = PATH.split(';').filter(dir => !existsSync(join(dir, 'node.exe'))).join(';')
  run('Install hooks without Node on PATH')
  const { version } = json(join(release, 'plugin/.codex-plugin/plugin.json'))
  const hooks = join(home, '.codex/plugins/cache/t3-pstack/t3-pstack', version, 'hooks/codex-hooks.json')
  const command = json(hooks).hooks.PreToolUse[0].hooks[0].commandWindows
  assert.ok(command.startsWith('"' + node.replaceAll('\\', '/') + '" '))
  const probe = { cwd: home, env: { ...env, T3CODE_HOME: dirname(desktop), T3CODE_THREAD_ID: 'smoke' }, windowsHide: true }
  const t3 = t3Fixture(probe.env.T3CODE_HOME)
  t3.open('smoke')
  t3.turn('smoke')
  execFileSync(node, [join(dirname(hooks), 'continuity.mjs'), 'begin', 'Check hooks'], probe)
  const check = cmd => JSON.parse(execFileSync(node, [join(dirname(hooks), 'pretool.mjs'), 'codex'], {
    ...probe, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'exec_command', tool_input: { cmd } }),
  }))
  assert.equal(check('git push --force').hookSpecificOutput.permissionDecision, 'deny')
  assert.deepEqual(check('gh pr merge 7'), {})
  assert.deepEqual(check('Remove-Item file'), {})
  assert.equal(read(pointer), before[2])
  console.log('Installer smoke tests passed.')
} finally {
  assert.equal(dirname(realpathSync.native(home)), realpathSync.native(tmpdir()))
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
