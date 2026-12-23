import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, linkSync, symlinkSync, unlinkSync } from 'node:fs'
import { tool, verifyContainment } from './tools.mjs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { gitExe } from './worktree.mjs'
import { workload, commitGit } from './mxc.mjs'

test('cmd preserves quoted for options without changing other executables', async t => {
  const a = fixture(t).worker()
  const shell = argv => tool(a, { op: 'shell', argv })
  for (const cmd of ['cmd', 'CMD.EXE']) {
    const result = await shell([cmd, '/d', '/c', 'for /f "tokens=2 delims=:" %A in ("key:value") do @echo %A'])
    assert.equal(result.stdout.trim(), 'value', result.stderr)
  }
  const node = await shell([process.execPath, '-e', 'console.log("one argument")'])
  assert.equal(node.stdout.trim(), 'one argument', node.stderr)
})

test('edit creates missing parents inside the checkout', async t => {
  const a = fixture(t).worker()
  const edit = path => tool(a, { op: 'edit', path, text: 'new' })
  const result = await edit('src/nested/file')
  assert.equal(result.exitCode, 0, result.stderr)
  assert.equal(readFileSync(join(a.cwd, 'src/nested/file'), 'utf8'), 'new')
  assert.notEqual((await edit('outside/../../file')).exitCode, 0)
  assert.equal(existsSync(join(a.cwd, 'outside')), false)
})

test('the sandbox PATH resolves Node and Windows PowerShell', async t => {
  const a = fixture(t).worker()
  const node = await tool(a, { op: 'shell', argv: ['node', '--version'] })
  assert.equal(node.stdout.trim(), process.version, node.stderr)
  const ps = await tool(a, { op: 'shell', argv: ['powershell', '-NoProfile', '-NonInteractive', '-Command', 'Write-Output ready'] })
  assert.equal(ps.stdout.trim(), 'ready', ps.stderr)
})

for (const role of ['implementation', 'tester']) {
  test(role + ' can delete scratch files but MXC preserves read-only files', async t => {
    const a = { ...fixture(t).worker(), role }
    const scratch = join(a.scratch, 'draft')
    writeFileSync(scratch, 'temp')
    const cleanup = await tool(a, { op: 'shell', argv: ['cmd', '/d', '/c', 'cd /d %USERPROFILE% && del draft'] })
    assert.equal(cleanup.exitCode, 0, cleanup.stderr)
    assert.equal(existsSync(scratch), false)
    const file = role === 'tester' ? 'tracked' : '.git'
    const before = readFileSync(join(a.cwd, file))
    const blocked = await tool(a, { op: 'shell', argv: ['cmd', '/d', '/c', 'del /a ' + file + ' & if exist ' + file + ' exit /b 1'] })
    assert.notEqual(blocked.exitCode, 0)
    assert.match(blocked.stderr, /access is denied/i)
    assert.deepEqual(readFileSync(join(a.cwd, file)), before)
  })
}

test('admission refuses pre-existing hard links and junctions and probes link creation', async t => {
  const { repo, worker } = fixture(t)
  const a = worker()
  const alias = join(a.cwd, 'alias')
  linkSync(join(repo, 'tracked'), alias)
  await assert.rejects(verifyContainment(a), /hard link/)
  unlinkSync(alias)
  await verifyContainment(a)
  symlinkSync(repo, alias, 'junction')
  await assert.rejects(verifyContainment(a), /Redirected/)
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
})

test('MXC denies parent, sibling, host temp, Git mutations, network and nested writes', async t => {
  const { worker, home, repo, base } = fixture(t)
  const a = worker()
  const b = worker()
  const sentinel = join(home, 'secret')
  writeFileSync(sentinel, 'private')
  const cache = join(b.scratch, 'cache')
  writeFileSync(cache, 'private')
  const server = createServer(socket => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const pointer = readFileSync(join(a.cwd, '.git'))
  const targets = [join(repo, 'tracked'), join(b.cwd, 'tracked'), sentinel, cache, join(a.commitScratch, 'x'),
    join(a.gitDir, 'index'), join(a.commonDir, 'objects/x'), join(a.refDir, 'run'), join(a.logDir, 'run'),
    join(a.commonDir, 'config'), join(a.cwd, '.git'), join(a.cwd, '.git:stream')]
  const source = String.raw`
    const fs = require('fs'), assert = require('assert/strict')
    const {targets, port} = JSON.parse(fs.readFileSync(0, 'utf8'))
    const denied = fn => assert.throws(fn, e => ['EPERM', 'EACCES'].includes(e.code))
    fs.writeFileSync('local','allowed')
    assert.ok(process.env.TEMP.startsWith(process.env.USERPROFILE + require('path').sep))
    fs.mkdirSync(process.env.TEMP, {recursive:true})
    fs.writeFileSync(process.env.TEMP + '/cache','ok')
    assert.equal(process.env.T3CODE_THREAD_ID, undefined)
    for(const target of targets.slice(0,4)) denied(() => fs.readFileSync(target))
    for(const target of targets) denied(() => fs.appendFileSync(target, 'forbidden'))
    denied(() => fs.renameSync('.git', 'renamed'))
    denied(() => fs.unlinkSync('.git'))
    denied(() => fs.renameSync('local','.git'))
    const child = require('child_process').spawnSync(process.execPath,
      ['-e', "const fs = require('fs');fs.writeFileSync('nested','yes');fs.writeFileSync(process.argv[1],'bad')", targets[0]])
    assert.equal(child.status,1)
    const socket = require('net').connect(port, '127.0.0.1')
    socket.once('connect', () => { throw Error('Loopback open') })
    socket.once('error', () => console.log('blocked'))
  `
  const result = await workload(a, [process.execPath, '-e', source],
    { stdin: JSON.stringify({ targets, port: server.address().port }) })
  assert.equal(result.exitCode, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'blocked')
  assert.deepEqual(readFileSync(join(a.cwd, '.git')), pointer)
  assert.equal(readFileSync(cache, 'utf8'), 'private')
  for (const path of targets.slice(0, 2)) assert.equal(readFileSync(path, 'utf8'), 'original')
  assert.equal(readFileSync(sentinel, 'utf8'), 'private')
  assert.ok(existsSync(join(a.cwd, 'nested')))
  assert.ok(existsSync(join(a.scratch, 'Packages')))
  const history = await workload(a, [gitExe, 'log', '-1', '--format=%H'])
  assert.equal(history.stdout.trim(), base, history.stderr)
  assert.equal((await workload(a, [gitExe, 'status', '--porcelain'])).stderr, '')
  const git = commitGit(a)
  assert.equal((await git(['rev-parse', 'HEAD'])).trim(), base)
  await assert.rejects(git(['update-ref', 'refs/heads/elsewhere', base]))
  await assert.rejects(git(['config', '--file', join(a.cwd, 'tracked'), 'test.x', '1']))
  assert.equal(readFileSync(join(a.cwd, 'tracked'), 'utf8'), 'original')
})
