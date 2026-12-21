import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launch, trust } from './codex.mjs'

const isolated = process.argv[3] === '--isolated'
const id = process.argv[2]
const home = resolve(homedir())
const local = process.env.LOCALAPPDATA
const root = join(local, 'Programs/T3WorkerSandbox')
const stage = resolve('release')
const release = join(root, 'releases', 'pstack-' + id)
const ops = join(root, 'ops')
const desktop = join(home, '.t3/userdata')
const sandbox = join(home, '.t3-mxc/userdata')
const policyDir = join(sandbox, 'poteto-mxc')
const programs = join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs')
const backup = join(root, 'backups', randomUUID())
const changes = []
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const mkdir = path => mkdirSync(path, { recursive: true })
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'

function guard(path) {
  if (isolated && !resolve(path).startsWith(home + sep)) throw Error('Outside isolated home ' + path)
  for (let p = resolve(path); p !== dirname(p); p = dirname(p)) {
    const entry = stat(p)
    if (entry?.isSymbolicLink() || entry?.isFile() && entry.nlink !== 1) throw Error('Redirected path ' + p)
  }
  return path
}

function config(path) {
  if (!existsSync(guard(path))) return {}
  try {
    const value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  throw Error('Check JSON in ' + path)
}

function record(path, atomic = false) {
  guard(path)
  mkdir(dirname(path))
  mkdir(guard(backup))
  const old = stat(path) ? join(backup, String(changes.length)) : null
  const change = { path, old }
  writeFileSync(join(backup, 'changes.json'), json([...changes, change]))
  if (old) {
    if (atomic) cpSync(path, old)
    else renameSync(path, old)
  }
  changes.push(change)
}

function write(path, bytes) {
  if (existsSync(guard(path)) && readFileSync(path).equals(Buffer.from(bytes))) return
  const temp = path + '.' + randomUUID()
  mkdir(dirname(path))
  writeFileSync(temp, bytes, { flag: 'wx' })
  record(path, true)
  renameSync(temp, path)
}

function link(path, target) {
  guard(dirname(path))
  guard(target)
  if (stat(path)) {
    if (!stat(path).isSymbolicLink() || realpathSync.native(path) !== target)
      throw Error('Conflicting provider or dependency at ' + path)
    return
  }
  if (path.startsWith(release + sep)) mkdir(dirname(path))
  else record(path)
  symlinkSync(target, path, 'junction')
}

function sameTree(source, target, links = {}) {
  if (!stat(target)) return false
  const pending = ['']
  while (pending.length) {
    const dir = pending.pop()
    const entries = new Set(readdirSync(join(target, dir)))
    const items = existsSync(join(source, dir)) ? readdirSync(join(source, dir), { withFileTypes: true }) : []
    for (const item of items) {
      const name = join(dir, item.name)
      const dest = join(target, name)
      if (!entries.delete(item.name) || stat(dest).isSymbolicLink()) return false
      if (item.isDirectory()) pending.push(name)
      else if (!readFileSync(join(source, name)).equals(readFileSync(dest))) return false
    }
    for (const name of entries) {
      const extra = join(dir, name).replaceAll('\\', '/')
      if (!links[extra] && !Object.keys(links).some(k => k.startsWith(extra + '/'))) return false
      if (!links[extra]) {
        const subdir = join(dir, name)
        if (!stat(join(target, subdir)).isDirectory()) return false
        pending.push(subdir)
      }
    }
  }
  return true
}

function publishRelease() {
  const { links } = JSON.parse(readFileSync(join(stage, 'manifest.json')))
  if (existsSync(guard(release))) {
    if (!sameTree(stage, release, links)) throw Error('Unexpected files in ' + release)
  } else {
    mkdir(dirname(release))
    renameSync(stage, release)
  }
  for (const [path, target] of Object.entries(links)) link(join(release, path), join(release, target))
  const preload = pathToFileURL(join(release, 'sandbox/preload.mjs')).href
  execFileSync(join(release, 'bin/node.exe'), ['--import', preload, '-e',
    'if (!globalThis.t3WorkerSandbox?.prepare) process.exit(1)'], {
    env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, T3CODE_HOME: join(home, '.t3-mxc'),
      T3_MXC_SERVER_ROOT: join(release, 'server') }, windowsHide: true,
  })
}

const node = join(release, 'bin/node.exe')
const systemNode = process.env.PATH.split(';').filter(Boolean).map(dir => join(dir, 'node.exe')).find(existsSync)
const needsNode = !systemNode || !spawnSync(systemNode, ['-v'], { encoding: 'utf8', windowsHide: true })
  .stdout?.match(/^v(?:2[2-9]|[3-9]\d)\./)

function profile(host, path) {
  cpSync(join(release, 'plugin'), path, { recursive: true })
  if (host !== 'codex') {
    for (const dir of ['shared', host]) cpSync(join(release, 'profiles', dir), path, { recursive: true })
    rmSync(join(path, 'skills/poteto-mode/agents/openai.yaml'))
  }
  if (needsNode) {
    const manifest = join(path, { codex: 'hooks/codex-hooks.json', claude: 'hooks/hooks.json',
      antigravity: 'hooks.json' }[host])
    const hooks = JSON.stringify(JSON.parse(readFileSync(manifest)), (key, value) =>
      /^command(Windows)?$/.test(key) ? value.replace(/^node /, '"' + node.replaceAll('\\', '/') + '" ') : value, 2)
    writeFileSync(manifest, hooks + '\n')
  }
}

function plugin(source, target) {
  if (sameTree(source, guard(target))) return
  record(target)
  renameSync(source, target)
}

function variable(instance, name) {
  const fields = instance.environment?.filter(v => v.name.toUpperCase() === name) ?? []
  if (fields.length > 1) throw Error('Duplicate environment variable ' + name)
  const [field] = fields
  if (field?.sensitive || field?.secret || field?.valueRedacted) throw Error('Cannot merge private ' + name)
  return field
}

function accountHome(key, instance, adapter) {
  const codex = instance.driver === 'codex'
  const name = codex ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const source = variable(instance, name)
  const target = variable(adapter, name)
  for (const field of [source, target]) {
    if (field && !field.value?.trim()) throw Error('Missing ' + name + ' for ' + key)
  }
  function directory(value) {
    const path = value.trim().replace(/^~(?=[\\/]|$)/, () => home)
    if (!isAbsolute(path)) throw Error('Expected an absolute path for ' + name + ' in ' + key)
    return resolve(path)
  }
  const configured = instance.config?.homePath?.trim()
  const selected = source?.value ?? (configured ? undefined : process.env[name])
  const dir = directory(configured || selected || join(home, codex ? '.codex' : '.claude'))
  for (const value of [source?.value, adapter.config?.homePath, target?.value]) {
    if (value && relative(dir, directory(value))) throw Error('Conflicting ' + name + ' for ' + key)
  }
  if (configured) (adapter.config ??= {}).homePath = dir
  if (selected && !target) (adapter.environment ??= []).push({ name, value: dir, sensitive: false })
  return dir
}

async function providers(stageOnLogin) {
  const settingsPath = join(desktop, 'settings.json')
  const settings = config(settingsPath)
  const instances = settings.providerInstances ??= {}
  const protectedPath = join(sandbox, 'settings.json')
  const protectedSettings = config(protectedPath)
  protectedSettings.environmentName ??= 'Windows Worker Sandbox'
  const protectedInstances = protectedSettings.providerInstances ??= {}
  const policyPath = join(policyDir, 'policy.json')
  const policy = config(policyPath)
  policy.enabled ??= true
  if (policy.enabled !== true) throw Error('Worker policy is disabled. Review ' + policyPath)
  const enrolled = policy.providers ??= {}
  const drivers = ['codex', 'claudeAgent', 'antigravity']
  for (const driver of drivers) instances[driver] ??= { driver }
  const claude = join(home, '.local/share/t3-pstack/plugin')
  const codexHomes = new Set()
  for (const [key, instance] of Object.entries(instances)) {
    const { driver } = instance
    if (!drivers.includes(driver) || instance.enabled === false) continue
    const options = instance.config || {}
    const adapter = protectedInstances[key] ??= { driver }
    if (adapter.driver !== driver) throw Error('Different protected driver for ' + key)
    if (options.binaryPath) (adapter.config ??= {}).binaryPath ??= options.binaryPath
    enrolled[key] ??= { driver, verified: true }
    if (enrolled[key].driver !== driver || !enrolled[key].verified) throw Error('Check enrollment for ' + key)
    if (driver === 'claudeAgent') {
      accountHome(key, instance, adapter)
      const name = 'CLAUDE_CODE_PLUGIN_DIRS'
      const env = variable(instance, name)
      const dirs = (env?.value || process.env[name] || '').split(';').filter(Boolean)
      if (!dirs.includes(claude)) dirs.push(claude)
      if (env) env.value = dirs.join(';')
      else (instance.environment ??= []).push({ name, value: dirs.join(';'), sensitive: false })
    }
    if (driver === 'antigravity') {
      if (options.homePath) (adapter.config ??= {}).homePath ??= options.homePath
      instance.enabled = true
      adapter.enabled ??= true
      const dir = join('providers/antigravity', hash(key))
      const profileDir = join(desktop, dir)
      const path = join(profileDir, 'config/config.json')
      const prefs = config(path)
      if (prefs.plugins?.['t3-pstack']?.enabled === false) {
        prefs.plugins['t3-pstack'].enabled = true
        write(path, json(prefs))
      }
      const source = resolve(hash(key))
      profile(driver, source)
      plugin(source, join(profileDir, 'config/plugins/t3-pstack'))
      if (!stageOnLogin) link(join(sandbox, dir), profileDir)
    }
    if (driver === 'codex') {
      const dir = accountHome(key, instance, adapter)
      adapter.config ??= {}
      if (adapter.config.setupMode === 'managed') throw Error('Check protected Codex setup mode for ' + key)
      adapter.config.setupMode = 'existing'
      const override = variable(instance, 'T3CODE_CODEX_LAUNCH_ARGS')
      const args = override?.value?.trim() ? override : options
      const field = args === override ? 'value' : 'launchArgs'
      if (!args[field]?.trim().endsWith(launch)) args[field] = [args[field], launch].filter(Boolean).join(' ')
      options.setupMode = 'existing'
      instance.config = options
      if (codexHomes.has(dir)) continue
      codexHomes.add(dir)
      const temp = resolve(randomUUID())
      const cache = 'plugins/cache/t3-pstack/t3-pstack'
      const { version } = config(join(release, 'plugin/.codex-plugin/plugin.json'))
      const source = join(temp, cache, version)
      const toml = guard(join(dir, 'config.toml'))
      const out = join(temp, 'config.toml')
      profile(driver, source)
      if (existsSync(toml)) cpSync(toml, out)
      try {
        await trust(temp, source, options.binaryPath)
        plugin(dirname(source), join(dir, cache))
        write(toml, readFileSync(out))
      } finally {
        rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
  const source = resolve('claude')
  profile('claude', source)
  plugin(source, claude)
  write(settingsPath, json(settings))
  if (!stageOnLogin) {
    write(protectedPath, json(protectedSettings))
    write(policyPath, json(policy))
  }
  write(join(home, '.local/state/t3-pstack/continuity/desktop-workers'), '1\n')
  const marker = join(policyDir, 'protected-only')
  if (!existsSync(guard(marker))) write(marker, '')
  const sheet = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 't3-pstack/models.md')
  if (!existsSync(guard(sheet))) {
    const roles = config(join(release, 'plugin/models.json')).roles
    write(sheet, ['# defaults: 3', 'session hook: off', ...roles.map(r => r.role + ': inherit-parent'), ''].join('\n'))
  }
}

function powershell(file, ...args) {
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', file, ...args],
    { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  if (result.error) throw Error('Install PowerShell 7.5 or newer and put pwsh.exe on PATH. ' + result.error.message)
  if (result.status !== 0) throw Error('Setup failed in ' + file)
  return result.stdout.trim()
}

function launchers() {
  const shortcuts = resolve('shortcuts')
  mkdir(shortcuts)
  powershell(join(release, 'installer/shortcuts.ps1'), ops, shortcuts)
  for (const name of ['serve.ps1', 'catalog.ps1', 'login-task.ps1']) {
    const script = readFileSync(join(release, 'ops', name), 'utf8')
      .replace(/releases\\0\.1\.16-r\d+/, () => 'releases\\pstack-' + id)
    write(join(ops, name), script)
  }
  for (const name of readdirSync(shortcuts)) write(join(programs, name), readFileSync(join(shortcuts, name)))
}

try {
  if (isolated && (!home.startsWith(tmpdir() + sep) || !existsSync(join(home, 'isolated-test'))))
    throw Error('Expected an isolated temporary home')
  if (!isolated && !existsSync(join(home, '.t3/bin/t3.cmd'))) throw Error('Install and open T3 Code before setup.')
  if (!/^[0-9a-f]{16}$/.test(id)) throw Error('Invalid release')
  guard(root)
  guard(policyDir)
  guard(join(home, '.t3-mxc/worker-service.json'))
  const stageOnLogin = powershell(join(stage, 'installer/backend.ps1'), isolated ? 'Isolated' : 'Preflight') === 'StageOnLogin'
  console.log('Configuring T3 pstack ' + id)
  publishRelease()
  await providers(stageOnLogin)
  launchers()
  write(join(ops, 'pstack-release.txt'), id + '\n')
  if (stageOnLogin) console.log('The separate backend stays online and will use the new release at next sign-in.')
  else if (!isolated) powershell(join(release, 'installer/backend.ps1'), 'Start')
  console.log('Setup complete.')
  if (changes.length) console.log('Backups:', backup)
  console.log('Open T3 Code normally. Local worker registration and MXC verification need no pairing.')
} catch (error) {
  console.error(error.message)
  for (const { path, old } of changes.reverse()) {
    try {
      if (stat(path)) renameSync(path, join(backup, 'failed-' + randomUUID()))
      if (old) renameSync(old, path)
    } catch {
      console.error('Restore manually:', path, old)
    }
  }
  if (changes.length) console.error('Setup failed. Recovery files:', backup)
  process.exitCode = 1
}
