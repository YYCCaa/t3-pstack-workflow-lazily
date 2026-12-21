import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { prepare, gitExe } from './worktree.mjs'
import { verifyContainment } from './tools.mjs'
import { workload } from './mxc.mjs'

const [output, id] = process.argv.slice(2)
const audit = realpathSync.native(output)
const server = id === '--server'
const result = server && JSON.parse(readFileSync(join(audit, 'verification.json')))
const run = server ? result.branch.split('/')[1] : id
const observedAt = new Date().toISOString()
const processes = execFileSync(join(process.env.SystemRoot, 'System32/tasklist.exe'),
  ['/FI', 'IMAGENAME eq Godot*', '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
const godotProcesses = processes.split(/\r?\n/).filter(line => /^"Godot/i.test(line)).length
console.log({ observedAt, godotProcesses })
assert.equal(godotProcesses, 0, 'Godot is running. Cannot establish a clean process exit.')
assert.match(run, /^[a-f0-9]{32}$/)
const game = server ? join(audit, 'userdata/poteto-mxc', run) : join(audit, run)
if (server) {
  assert.equal(result.game, join(game, 'checkout'))
  assert.equal(result.revoked, true)
}
const log = readFileSync(join(game, server ? 'scratch-1/game.log' : 'game.log'), 'utf8')
for (const pattern of [/Restored /, /Build succeeded/, /Failed:\s+0,\s+Passed:\s+71/,
  /Test Run Successful/, /Using Device #0/, /Saved, reloaded and quit/]) assert.match(log, pattern)
const frames = join(game, server ? 'scratch-1' : 'runtime', 'game', '.audit')
const sessions = readdirSync(frames).filter(name => /^session-\d+$/.test(name))
assert.equal(sessions.length, 1)
const session = join(frames, sessions[0])
const save = join(session, 'lab.aifgsave.json')
const before = JSON.parse(readFileSync(save + '.bak'))
const after = JSON.parse(readFileSync(save))
assert.equal(after.seed, before.seed)
assert.ok(before.tick > 0 && after.tick >= before.tick)
for (let i = 0; i < 8; i++) {
  const frame = join(session, String(i).padStart(3, '0'))
  assert.equal(readFileSync(frame + '.ready', 'utf8').trim(), frame + '.png')
  assert.equal(readFileSync(frame + '.png').readUInt32BE(0), 0x89504e47)
}
const repo = join(audit, 'game-source')
const base = execFileSync(gitExe, ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const workerId = randomUUID().replaceAll('-', '')
const directory = join(audit, workerId)
mkdirSync(directory)
const a = { ...prepare({ repo, base, workerId, directory }), role: 'tester', directory,
  tools: [], evidence: [], scratch: join(directory, 'runtime'), commitScratch: join(directory, 'commit') }
for (const path of [a.scratch, a.commitScratch]) mkdirSync(path)
await verifyContainment(a)
const denied = String.raw`
  const fs = require('fs'), assert = require('assert/strict')
  const [save, ...dirs] = JSON.parse(fs.readFileSync(0, 'utf8'))
  const blocked = fn => assert.throws(fn, err => ['EPERM', 'EACCES'].includes(err.code))
  blocked(() => fs.readFileSync(save))
  blocked(() => fs.openSync(save, 'r+'))
  for (const dir of dirs) {
    blocked(() => fs.readdirSync(dir))
    blocked(() => fs.openSync(require('path').join(dir, 'probe'), 'wx'))
  }
`
const dirs = ['nuget-cache', 'Godot', '.dotnet'].map(name => join(game, server ? 'scratch-1' : 'runtime', name))
for (const dir of dirs) assert.ok(readdirSync(dir).length > 0)
const check = await workload(a, [process.execPath, '-e', denied], { stdin: JSON.stringify([save, ...dirs]) })
assert.equal(check.exitCode, 0, check.stderr)
console.log({ run, base, workerId, frames: 8, cacheIsolation: true, ticks: [before.tick, after.tick] })
