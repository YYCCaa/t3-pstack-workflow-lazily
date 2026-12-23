import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { protectSandboxCommand } from '../continuity/guard.mjs'
import { workload } from './mxc.mjs'
import { verifyFiles } from './worktree.mjs'

function inside() {
  const fs = require('node:fs')
  const path = require('node:path')
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'))
  fs.mkdirSync(process.env.TEMP, { recursive: true })
  if (payload.op === 'probe') {
    const assert = require('node:assert/strict')
    const denied = fn => assert.throws(fn, e => ['EACCES', 'EPERM'].includes(e.code))
    fs.writeFileSync(payload.marker, 'ok', { flag: 'wx' })
    fs.writeFileSync(path.join(process.env.TEMP, 'test'), 'ok')
    assert.ok(process.env.TEMP.startsWith(process.env.USERPROFILE + path.sep))
    denied(() => fs.readFileSync(payload.canary))
    denied(() => fs.linkSync(payload.canary, payload.marker + '.link'))
    denied(() => fs.linkSync(payload.source ?? '.git', payload.marker + '.git'))
    for (const file of payload.readonly) denied(() => fs.openSync(file, 'r+'))
    for (const directory of payload.protectedDirs)
      denied(() => fs.openSync(path.join(directory, path.basename(payload.marker)), 'wx'))
    fs.unlinkSync(payload.marker)
    process.stdout.write('contained')
    return
  }
  if (payload.op === 'shell') {
    const { spawnSync } = require('node:child_process')
    const [executable, ...args] = payload.argv
    const result = spawnSync(executable, args, {
      windowsVerbatimArguments: /^cmd(?:\.exe)?$/i.test(path.basename(executable)) && args.some(arg => arg.includes('"')),
      stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
    return
  }
  if (!payload.path || payload.path.includes(':') || path.isAbsolute(payload.path) ||
      payload.path.split(/[\\/]/).some(p => !p || /^\.git$/i.test(p) || /[. ]$/.test(p)))
    throw Error('Expected a checkout file')
  const file = payload.path
  if (payload.op === 'read') return process.stdout.write(fs.readFileSync(file))
  if (payload.op === 'edit') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    return fs.writeFileSync(file, payload.text)
  }
  if (payload.op === 'patch') {
    const text = fs.readFileSync(file, 'utf8')
    if (!payload.before || text.split(payload.before).length !== 2) throw Error('Expected a unique match')
    return fs.writeFileSync(file, text.replace(payload.before, () => payload.after))
  }
  if (payload.op === 'digest') {
    process.stdout.write(require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'))
    return
  }
  throw Error('Unknown tool')
}

function execute(a, payload, signal, timeoutMs) {
  return workload(a, [process.execPath, '-e', '(' + inside.toString() + ')()'],
    { stdin: JSON.stringify(payload), signal, timeoutMs })
}

export async function verifyContainment(a, signal) {
  if (a.role === 'main') {
    const name = '.t3-probe-' + randomUUID()
    const marker = join(a.audit, name)
    const canary = join(a.directory, name)
    writeFileSync(canary, name, { flag: 'wx' })
    const head = join(a.gitDir, 'HEAD')
    const result = await execute(a, {
      op: 'probe', marker, canary, source: head, readonly: [head, join(a.gitDir, 'config')],
      protectedDirs: [a.cwd, a.gitDir, join(a.cwd, '.audit'), join(a.cwd, '.audit/poteto')],
    }, signal)
    if (result.exitCode || result.stdout !== 'contained' || existsSync(marker) ||
        readFileSync(canary, 'utf8') !== name) throw Error('Containment probe failed: ' + result.stderr)
    return
  }
  for (const path of [a.cwd, a.scratch, a.commitScratch, ...a.evidence]) verifyFiles(path)
  const verifier = a.role !== 'implementation'
  const name = '.t3-probe-' + randomUUID()
  const marker = join(verifier ? a.scratch : a.cwd, name)
  const canary = join(a.directory, name)
  writeFileSync(canary, name, { flag: 'wx' })
  const result = await execute(a, {
    op: 'probe', marker, canary,
    readonly: [join(a.cwd, '.git'), join(a.commonDir, 'config'), join(a.gitDir, 'HEAD')],
    protectedDirs: [a.refDir, a.logDir, join(a.commonDir, 'objects'), a.commitScratch, ...(verifier ? [a.cwd] : [])],
  }, signal)
  if (result.exitCode || result.stdout !== 'contained' || readFileSync(canary, 'utf8') !== name ||
      existsSync(marker)) throw Error('Containment probe failed: ' + result.stderr)
}

function accessFailure(stderr) {
  return /^(?:Error: |[ \t]*code: ['"])?(?:EPERM|EACCES|EROFS)(?:[:'"]|$)/im.test(stderr) ||
    /(?:^|: )(?:permission denied|operation not permitted|read-only file system|access (?:to the path .* )?is denied)(?:[.:,]|$)/im.test(stderr)
}

export async function tool(a, request, signal) {
  if (a.role !== 'main' && a.role !== 'implementation' && ['edit', 'patch'].includes(request.op))
    throw Error('Unavailable tool')
  if (!['shell', 'read', 'edit', 'patch', 'digest'].includes(request.op)) throw Error('Unavailable tool')
  const mainWrite = a.role === 'main' && ['edit', 'patch', 'shell'].includes(request.op)
  function denied(reason, result = { exitCode: 1 }) {
    return { ...result, stdout: '', stderr: reason + '\n' + a.layout.guidance }
  }
  if (mainWrite && request.op !== 'shell') {
    const path = request.path.replaceAll('\\', '/')
    if (!path.toLowerCase().startsWith(a.layout.base) || path.includes(':') ||
        path.split('/').some(part => !part || /^\.git$/i.test(part) || /[. ]$/.test(part)))
      return denied('Write refused. Use a file in the active record.')
  }
  if (request.op === 'shell') {
    if (!Array.isArray(request.argv) || !request.argv.length ||
      !request.argv.every(arg => typeof arg === 'string')) throw Error('Expected an argument list')
    try { protectSandboxCommand(request.argv.join(' ')) } catch (error) {
      if (!mainWrite) throw error
      return denied('Protected command refused. Request an authorized host operation.')
    }
  }
  const result = await execute(a, request, signal, request.op === 'shell' ? 300000 : 30000)
  if (mainWrite && result.exitCode && accessFailure(result.stderr))
    return denied('Filesystem access denied.', result)
  return result
}
