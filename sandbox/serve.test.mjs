import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture } from './fixture.mjs'

test('the launched server can stat files and run tools while MXC commands wait', async t => {
  const { home, worker } = fixture(t)
  const policy = join(home, 'userdata/poteto-mxc')
  for (const dir of ['userdata/poteto-mxc', 'bin', 'sandbox', 'server/dist'])
    mkdirSync(join(home, dir), { recursive: true })
  writeFileSync(join(policy, 'protected-only'), '')
  writeFileSync(join(policy, 'policy.json'), '{"enabled":true,"providers":{}}')
  copyFileSync(process.execPath, join(home, 'bin/node.exe'))
  writeFileSync(join(home, 'sandbox/preload.mjs'), '')
  writeFileSync(join(home, 'server/dist/bin.mjs'), `
    import { createServer } from 'node:http'
    import { stat, writeFile } from 'node:fs/promises'
    import { setTimeout as sleep } from 'node:timers/promises'
    import { workload } from '${new URL('./mxc.mjs', import.meta.url)}'
    const assignment = ${JSON.stringify(worker())}
    const run = ms => workload(assignment, ['node', '-e', 'setTimeout(()=>{},' + ms + ')'])
    const long = [run(10000), run(10000), run(10000)]
    await sleep(1500)
    const start = performance.now()
    const [, short] = await Promise.all([stat('.'), run(0)])
    const elapsed = performance.now() - start
    const codes = [short, ...await Promise.all(long)].map(r => r.exitCode)
    await writeFile('result.json', JSON.stringify({ elapsed, codes, pool: process.env.UV_THREADPOOL_SIZE }))
    createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>'))
      .listen(Number(process.argv.at(-2)), '127.0.0.1')
  `)
  const socket = createServer()
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  const serve = action => spawnSync('pwsh.exe', ['-NoProfile', '-File', join(import.meta.dirname, 'serve.ps1'),
    action, '-Release', home, '-ProfileDir', home, '-Port', String(port)],
    { stdio: 'ignore', windowsHide: true, env: { ...process.env, UV_THREADPOOL_SIZE: '4' } })
  try {
    assert.equal(serve('Start').status, 0)
    const { elapsed, codes, pool } = JSON.parse(readFileSync(join(home, 'result.json')))
    assert.deepEqual(codes, [0, 0, 0, 0])
    assert.ok(elapsed < 5000, `stat and short command took ${elapsed} ms with pool ${pool}`)
    assert.equal(pool, '64')
  } finally {
    serve('Stop')
  }
})

test('policy commands distinguish missing and invalid settings and preserve readable JSON', t => {
  const { home } = fixture(t)
  const dir = join(home, 'userdata/poteto-mxc')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'protected-only'), '')
  const policy = join(dir, 'policy.json')
  for (const file of ['bin/node.exe', 'server/dist/bin.mjs', 'sandbox/preload.mjs']) {
    mkdirSync(dirname(join(home, file)), { recursive: true })
    writeFileSync(join(home, file), '')
  }
  function run(action) {
    const result = spawnSync('pwsh.exe', ['-NoProfile', '-File', join(import.meta.dirname, 'serve.ps1'),
      action, '-Release', home, '-ProfileDir', home], { encoding: 'utf8', windowsHide: true })
    return result.stdout + result.stderr
  }
  assert.match(run('Status'), /Agent threads disabled[\s\S]*Worker server is offline/)
  for (const value of [undefined, '{', '[]', 'null']) {
    if (value !== undefined) writeFileSync(policy, value)
    for (const action of value === undefined ? ['AgentsOn', 'AgentsOff'] : ['Status', 'AgentsOn', 'AgentsOff'])
      assert.match(run(action), value === undefined ? /Missing.*policy\.json/s : /Invalid.*policy\.json/s)
  }
  writeFileSync(policy, '{"name":"東京"}')
  assert.match(run('AgentsOn'), /Agent threads allowed/)
  assert.match(readFileSync(policy, 'utf8'), /\n  "name": "東京"/)
  assert.match(run('AgentsOff'), /Agent threads disabled/)
})
