import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { store } from '../continuity/store.mjs'
import { fixture } from './fixture.mjs'

const server = realpathSync.native(process.argv[2])
const provider = process.argv[3]
const dedicated = process.env.T3_TEST_DEDICATED === '1'
const driver = ['codex', 'antigravity'].includes(provider) ? provider : 'claudeAgent'
const models = { codex: 'gpt-5.4', antigravity: 'gemini-4-neon', claudeAgent: 'claude-opus-4-6' }
if (dedicated) models.codex = 'gpt-6.3-astra'
const childDriver = process.env.T3_TEST_CHILD_DRIVER ?? driver
if (!Object.hasOwn(models, childDriver)) throw Error('Unsupported fixture child driver')
const selection = {
  parent: { driver, model: models[driver] },
  child: { driver: childDriver, model: models[childDriver] },
  explicit: process.env.T3_TEST_CHILD_DRIVER !== undefined,
}
const providers = Object.fromEntries([selection.parent, selection.child].map(({ driver, model }) =>
  [driver, { driver, verified: true, models: [model] }]))
const claude = driver === 'claudeAgent' ? provider : process.env.T3_TEST_CLAUDE
if (providers.claudeAgent && !claude) throw Error('Set T3_TEST_CLAUDE to the Claude executable')
const claudePath = providers.claudeAgent ? realpathSync.native(claude) : ''
const role = process.argv[4] ?? 'tester'
if (!['tester', 'auditor', 'implementation'].includes(role)) throw Error('Unsupported fixture role')
const dir = join(server, 'src/mcp')
const file = join(dir, 'WorkerSandbox.integration.test.ts')
const original = readFileSync(join(dir, 'OrchestratorMcpToolkit.integration.test.ts'), 'utf8').replaceAll('\r\n', '\n')
const spec = readFileSync(new URL('./server-test.ts.txt', import.meta.url), 'utf8')
const parts = spec.split('// INSERT')
function section(start, stop) {
  const a = original.indexOf(start)
  const b = original.indexOf(stop, a + 1)
  if (a < 0 || b < 0) throw Error('Unexpected T3 harness version')
  return original.slice(a, b).replaceAll('ServerSettings.layerTest()', 'ServerSettings.layerTest(settings)')
}
const harness = join(dir, '../orchestration-v2/testkit/WorkerSandboxHarness.ts')
const replay = readFileSync(join(dirname(harness), 'ProviderReplayHarness.ts'), 'utf8')
const dedicatedReplay = replay.replace('cwd: input.thread.worktreePath ?? workspace,',
  'cwd: input.thread.worktreePath ?? process.env.T3_TEST_REPO!,')
const source = parts[0] + section('import ', 'describe("orchestrator MCP toolkit"')
  .replace('testkit/ProviderReplayHarness.ts', dedicated ? 'testkit/WorkerSandboxHarness.ts' : 'testkit/ProviderReplayHarness.ts') +
  parts[1] + section('continuationRequests: Layer.succeed(', 'const layerProviderRegistry =')
    .replace('SqlitePersistence.layerMemory', 'databaseLayer')
  + 'const layerProviderRegistry = ProviderRegistryMock.layer(providers.map(makeProviderSnapshot));\n'
  + `const layerTest = HttpRouter.serve(McpHttpServer.layerMcpTransport(layerOrchestratorToolkit), {
       disableLogger: true, disableListenLog: true,
     }).pipe(
       Layer.provide(Layer.mock(McpSessionRegistry.McpSessionRegistry)({
         resolve: presented => Effect.succeed(presented === token ? scope : undefined),
       })),
     `
  + section('Layer.provideMerge(layerOrchestration),', 'const server = yield* McpServer.McpServer;')
    .replace('workspaceScanDirectory: Effect.succeed', 'workspaceScanDirectory: Effect.succeed, getById: () => Effect.succeed(Option.some({ id: projectId, workspaceRoot: cwd }))')
    .replace('CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript).pipe(', 'adapters.pipe(')
  + (dedicated ? `
        const db = new DatabaseSync(process.env.T3_TEST_DB!)
        db.prepare("INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES (?,?,?,'[]',?,?)")
          .run(projectId, "Sandbox", cwd, new Date().toISOString(), new Date().toISOString())
        db.close()
    ` : '')
  + section('const parentCreate =', 'const invocation: McpInvocationContext.')
    .replace('worktreePath: cwd,', dedicated ? 'worktreePath: null,' : 'worktreePath: cwd,')
    .replaceAll('modelSelection: codexSelection', 'modelSelection: { instanceId: parent.instanceId, model: parent.model }')
    .replace('text: parentPrompt', 'text: "sandbox-parent-turn"')
    .replace('Stream.runHead,', 'Stream.runHead, Effect.timeout("30 seconds"),')
  + parts[2]
const { home, repo: testRepo, base: testBase } = fixture({ after() {} })
const game = process.argv[5] && realpathSync.native(process.argv[5])
const repo = game ? join(home, 'game-source') : testRepo
let base = testBase
let grants = {}
let driverArgs
if (game) {
  if (role !== 'tester') throw Error('Expected tester for game run')
  const engine = realpathSync.native(process.argv[6])
  const dotnet = 'C:\\Program Files\\dotnet'
  const driver = fileURLToPath(new URL('./game-driver.cjs', import.meta.url))
  const feed = realpathSync.native(join(game, 'feed'))
  execFileSync('git', ['clone', '--local', '--no-hardlinks', join(game, 'game-source'), repo])
  base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  grants = { tools: [dotnet, dirname(engine)], evidence: [feed, driver] }
  driverArgs = JSON.stringify([driver, engine, dotnet, feed])
}
const data = join(home, 'userdata/poteto-mxc')
writeFileSync(join(repo, '.gitignore'), '\n.audit/\n', { flag: 'a' })
mkdirSync(data, { recursive: true })
const parentThread = 'thread:mcp-orchestrator-parent'
const main = store(join(home, '.local/state/t3-pstack/continuity'), parentThread)
if (dedicated) writeFileSync(join(data, 'protected-only'), '')
const task = dedicated ? null : main.begin({ goal: 'exercise protected dispatch', cwd: repo })
writeFileSync(join(data, 'policy.json'), JSON.stringify({
  enabled: true, providers,
  assignments: dedicated && !game ? [] : [{ parentThread, role, base, ...grants }],
}))
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(OPENAI_API_KEY|GEMINI_API_KEY)$/i.test(name))),
  T3CODE_HOME: home, USERPROFILE: home, HOME: home,
  T3_TEST_CLAUDE: claudePath, T3_TEST_ROLE: role, T3_TEST_SELECTION: JSON.stringify(selection),
  ANTHROPIC_API_KEY: 'local-fixture',
  T3_TEST_GAME: driverArgs ?? '', T3_TEST_RECORD: task?.id ?? '',
  T3_MXC_SERVER_ROOT: server, T3_TEST_REPO: repo, T3_TEST_DB: join(home, 'userdata/statev2.sqlite'),
  NODE_OPTIONS: ['./server-test-fetch.mjs', './preload.mjs']
    .map(file => '--import=' + new URL(file, import.meta.url).href).join(' '),
}
console.log({ server, home, enrollment: true, ...selection, role, test: 'WorkerSandbox.integration.test.ts' })
writeFileSync(file, source, { flag: 'wx' })
let addedHarness = false
try {
  if (dedicated) {
    if (replay === dedicatedReplay) throw Error('Unexpected T3 test workspace')
    writeFileSync(harness, dedicatedReplay, { flag: 'wx' })
    addedHarness = true
  }
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '../../node_modules/.bin/vp.cmd test run src/mcp/WorkerSandbox.integration.test.ts --testTimeout 350000; exit $LASTEXITCODE'],
    { cwd: server, env, timeout: 380000, windowsHide: true, stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
  if (!process.exitCode && main.workers(main.read().id).length) throw Error('Unreleased sandbox record')
  if (!process.exitCode) console.log(readFileSync(join(home, 'verification.json'), 'utf8'))
} finally {
  if (addedHarness && readFileSync(harness, 'utf8') === dedicatedReplay) unlinkSync(harness)
  if (readFileSync(file, 'utf8') === source) unlinkSync(file)
}
