import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const plugin = 't3-pstack@t3-pstack'
export const launch = '-c plugins.' + plugin + '.enabled=true'

function command(binary) {
  if (binary && binary !== 'codex') return [binary]
  for (const dir of process.env.PATH.split(';').filter(Boolean)) {
    const exe = join(dir, 'codex.exe')
    if (existsSync(exe)) return [exe]
    const js = join(dir, 'node_modules/@openai/codex/bin/codex.js')
    if (existsSync(js)) return [process.execPath, js]
  }
  throw Error('Install the Codex CLI used by T3 before running setup.')
}

async function session(home, binary, use) {
  const [exe, ...args] = command(binary)
  const proc = spawn(exe, [...args, 'app-server', ...launch.split(' ')], {
    cwd: home, env: { ...process.env, CODEX_HOME: home, GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'], timeout: 90000,
  })
  let failure
  proc.on('error', error => { failure = error })
  proc.stdin.on('error', error => { failure = error })
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method, params) {
    proc.stdin.write(JSON.stringify({ method, params, id: ++id }) + '\n')
    while (true) {
      const line = await lines.next()
      if (line.done) throw failure || Error('Codex app-server stopped during ' + method)
      const reply = JSON.parse(line.value)
      if (reply.id !== id || reply.method) continue
      if (reply.error) throw Error('Codex rejected ' + method + '. Check your Codex version and config.toml.')
      return reply.result
    }
  }
  try {
    await request('initialize', { clientInfo: { name: 't3-pstack-setup', version: '1' } })
    proc.stdin.write('{"method":"initialized"}\n')
    await use(request)
  } finally {
    proc.stdin.end()
    proc.kill()
  }
}

export async function trust(home, root, binary) {
  const path = join(root, 'hooks/codex-hooks.json')
  const { hooks } = JSON.parse(readFileSync(path))
  const expected = Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap(group => group.hooks.map(entry => ({
      event: event[0].toLowerCase() + event.slice(1),
      matcher: group.matcher ?? null,
      command: (entry.commandWindows || entry.command).replaceAll('${CLAUDE_PLUGIN_ROOT}', root),
    }))))
  async function list(request) {
    const { data } = await request('hooks/list', {})
    const found = data.flatMap(x => x.hooks).filter(h => h.pluginId === plugin)
    if (!found.some(h => h.eventName === 'preToolUse') || found.length !== expected.length ||
        !found.every(h => h.enabled && resolve(h.sourcePath) === path && h.currentHash &&
          expected.some(e => e.event === h.eventName && e.matcher === h.matcher && e.command === h.command)))
      throw Error('Codex did not load the exact bundled hooks. Check for conflicting plugins.')
    return found
  }
  await session(home, binary, async request => {
    const { layers } = await request('config/read', { includeLayers: true })
    const pending = (await list(request)).filter(h => h.trustStatus !== 'trusted')
    if (!pending.length) return
    const result = await request('config/value/write', {
      keyPath: 'hooks.state', mergeStrategy: 'upsert',
      value: Object.fromEntries(pending.map(h => [h.key, { trusted_hash: h.currentHash }])),
      expectedVersion: layers.find(l => l.name.type === 'user')?.version,
    })
    if (result.filePath !== join(home, 'config.toml')) throw Error('Unexpected Codex config target')
  })
  await session(home, binary, async request => {
    const listed = await list(request)
    const { data } = await request('skills/list', { cwds: [home] })
    if (!listed.every(h => h.trustStatus === 'trusted') ||
        !data.flatMap(x => x.skills).some(s => s.name === 't3-pstack:poteto-mode' && s.enabled))
      throw Error('Codex did not retain plugin trust and enabled skills.')
    console.log('Codex verified ' + listed.length + ' trusted hooks and poteto-mode.')
  })
}
