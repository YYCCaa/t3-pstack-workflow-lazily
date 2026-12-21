const fs = require('node:fs')
const { join, dirname } = require('node:path')
const { spawnSync, spawn } = require('node:child_process')
const [engine, dotnet, feed] = process.argv.slice(2)
const env = process.env
fs.mkdirSync(env.TEMP, { recursive: true })
const build = join(env.USERPROFILE, 'game')
fs.cpSync(process.cwd(), build, { recursive: true, filter: path => !path.endsWith('\\.git') })
process.chdir(build)
Object.assign(env, {
  DOTNET_ROOT: dotnet, GODOT_BIN: engine, GODOT4_BIN: engine,
  ProgramFiles: dirname(dotnet), 'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramData: env.USERPROFILE, NUGET_COMMON_APPLICATION_DATA: env.USERPROFILE,
  NUGET_HTTP_CACHE_PATH: join(env.USERPROFILE, 'http'), NUGET_PLUGINS_CACHE_PATH: join(env.USERPROFILE, 'plugins'),
  NUGET_SCRATCH: env.TEMP, SystemDrive: 'C:', OS: 'Windows_NT', PROCESSOR_ARCHITECTURE: 'AMD64',
  PATH: [dotnet, dirname(engine), env.PATH].join(';'),
  DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1', DOTNET_EnableDiagnostics: '0',
  MSBUILDDISABLENODEREUSE: '1', UseSharedCompilation: 'false',
  GitRepositoryConfigurationScope: 'local', EnableSourceControlManagerQueries: 'false', NuGetAudit: 'false',
})
fs.writeFileSync('NuGet.Config', '<configuration><packageSources><clear/><add key="offline" value="' +
  feed.replaceAll('&','&amp;') + '"/></packageSources></configuration>')
function run(exe, ...args) {
  console.log('Running', exe, ...args)
  const child = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true, timeout: 180000 })
  if (child.error) throw child.error
  if (child.status !== 0) throw Error(exe + ' exited ' + child.status)
}
env.MSBuildEnableWorkloadResolver = 'false'
run('dotnet', 'restore', 'AiFactoryGame.sln', '--disable-parallel', '-p:NuGetAudit=false', '-m:1')
run('dotnet', 'build', 'AiFactoryGame.sln', '--no-restore', '-m:1', '-p:EnableSourceControlManagerQueries=false')
run('dotnet', 'test', 'tests/AiFactoryGame.SimCore.Tests', '--no-build')
run(engine, '--headless', '--path', 'godot', '--import', '--quit')
env.DOTNET_PROCESSOR_COUNT = '1'
env.BuildInParallel = 'false'
run('dotnet', 'test', 'tests/AiFactoryGame.Godot.Tests/AiFactoryGame.Godot.Tests.csproj',
  '--no-build', '--logger', 'console;verbosity=detailed', '--diag', 'engine.diag', '--settings', '.runsettings')
const dir = join(process.cwd(), '.audit', 'session-' + Date.now())
fs.mkdirSync(dir, { recursive: true })
console.log('Session', dir)
env.FRONTIER_SESSION = dir
const child = spawn(engine, ['--path','godot','--resolution','1440x810','--max-fps','60'],
  { stdio: 'inherit', windowsHide: true })
const actions = ['Left 200 680','key Space','key S ctrl','key Escape','Left 800 305','key Escape','Left 720 620']
let index = 0
let deadline = Date.now() + 45000
const timer = setInterval(() => {
  const name = join(dir, String(index).padStart(3, '0'))
  if (Date.now() > deadline) throw Error('Game did not respond')
  if (index >= actions.length || !fs.existsSync(name + '.ready')) return
  if (fs.statSync(name + '.png').size < 10000) throw Error('Missing rendered frame')
  if (index === 3 && !fs.existsSync(join(dir, 'lab.aifgsave.json'))) return
  if (index === 5 && !fs.existsSync(join(dir, 'lab.aifgsave.json.bak'))) return
  const input = join(dir, String(index + 1).padStart(3, '0'))
  fs.writeFileSync(input + '.tmp', actions[index++])
  fs.renameSync(input + '.tmp', input + '.input')
  deadline = Date.now() + 30000
}, 100)
child.on('exit', code => {
  clearInterval(timer)
  if (code !== 0 || index !== actions.length) throw Error('Game closed early')
  console.log('Saved, reloaded and quit')
})
