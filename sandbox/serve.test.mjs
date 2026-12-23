import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture } from './fixture.mjs'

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
