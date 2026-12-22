import { spawn, probe } from '@microsoft/mxc-sdk/v1'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { gitExe, gitRoot } from './worktree.mjs'

function quote(word) {
  if (typeof word !== 'string' || word.includes('\0')) throw Error('Invalid argument')
  return '"' + word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'
}

function policy(a, commit) {
  const home = commit ? a.commitScratch : a.scratch
  const main = a.role === 'main'
  if (commit && a.role !== 'implementation') throw Error('Commit unavailable')
  const readonlyPaths = main ? [gitRoot, dirname(process.execPath), a.cwd, a.empty] : [gitRoot, a.empty, join(a.commonDir, 'objects'), join(a.commonDir, 'refs'),
    join(a.commonDir, 'HEAD'), join(a.commonDir, 'config'), join(a.commonDir, 'info'), a.gitDir]
  const readwritePaths = [home]
  const packed = join(a.commonDir, 'packed-refs')
  if (!main && existsSync(packed)) readonlyPaths.push(packed)
  if (main) readwritePaths.push(a.audit)
  else if (commit) {
    readonlyPaths.push(a.cwd)
    readwritePaths.push(a.gitDir, join(a.commonDir, 'objects'), a.refDir, a.logDir)
  } else {
    readonlyPaths.push(dirname(process.execPath), ...a.tools, ...a.evidence)
    if (a.role === 'implementation') {
      readonlyPaths.push(join(a.cwd, '.git'))
      readwritePaths.push(a.cwd)
    } else readonlyPaths.push(a.cwd)
  }
  const environment = {
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot,
    PATH: [...(commit ? [] : [dirname(process.execPath)]), join(gitRoot, 'mingw64/bin'),
      join(process.env.SystemRoot, 'System32')].join(';'),
    LOCALAPPDATA: home, APPDATA: home, USERPROFILE: home, HOME: home, TEMP: home, TMP: home,
    DOTNET_CLI_HOME: home, NUGET_PACKAGES: join(home, 'nuget-cache'), XDG_DATA_HOME: home,
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: a.cwd,
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: a.empty,
    GIT_CONFIG_KEY_2: 'maintenance.auto', GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'gc.auto', GIT_CONFIG_VALUE_3: '0',
  }
  if (commit) Object.assign(environment, {
    GIT_DIR: a.gitDir, GIT_WORK_TREE: a.cwd, GIT_LITERAL_PATHSPECS: '1',
    GIT_AUTHOR_NAME: 'T3 Worker', GIT_AUTHOR_EMAIL: 'worker@localhost',
    GIT_COMMITTER_NAME: 'T3 Worker', GIT_COMMITTER_EMAIL: 'worker@localhost',
  })
  return container(a.cwd, environment, readonlyPaths, readwritePaths)
}

function container(workingDirectory, environment, readonlyPaths, readwritePaths) {
  return {
    containment: { type: 'processcontainer' },
    network: { ingress: { default: 'deny', hostLoopback: 'deny' }, egress: { default: 'deny' } },
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
    workingDirectory, environment, inheritDefaultEnvironment: false,
    filesystem: { readonlyPaths: readonlyPaths.filter(p => !readwritePaths.includes(p)), readwritePaths },
  }
}

async function execute(request, stdin, signal) {
  signal?.throwIfAborted()
  const check = await probe(request)
  if (check.tier !== 'base-container' || check.warnings.length) throw Error('MXC policy unavailable')
  signal?.throwIfAborted()
  const proc = await spawn(request)
  const stop = () => proc.kill()
  const chunks = [[], []]
  let size = 0
  try {
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    for (const [i, stream] of [proc.standardOutput, proc.standardError].entries()) {
      stream.on('data', data => {
        size += data.length
        if (size > 8 * 1024 * 1024) stop()
        else chunks[i].push(data)
      })
    }
    const input = proc.standardInput
    input.on('error', () => stop())
    input.end(stdin ?? '')
    const result = await proc.wait()
    signal?.throwIfAborted()
    if (result.timedOut || proc.warnings.length || size > 8 * 1024 * 1024)
      throw Error('MXC workload exceeded limits or returned warnings')
    const [stdout, stderr] = chunks.map(list => Buffer.concat(list).toString())
    return { ...result, stdout, stderr }
  } finally {
    signal?.removeEventListener('abort', stop)
    proc.dispose()
  }
}

export function workload(a, argv, { stdin, signal, timeoutMs = 30000 } = {}) {
  return execute({ ...policy(a, false), command: argv.map(quote).join(' '), timeoutMs }, stdin, signal)
}

function writeText() {
  const fs = require('node:fs')
  const { file, text, existing, append } = JSON.parse(fs.readFileSync(0, 'utf8'))
  const fd = fs.openSync(file, !existing ? 'wx' : append ? fs.constants.O_WRONLY | fs.constants.O_APPEND : 'r+')
  try {
    const entry = fs.fstatSync(fd)
    if (!entry.isFile() || entry.nlink !== 1) throw Error('Unsupported file or hard link')
    if (existing && !append) fs.ftruncateSync(fd)
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  if (!append && fs.readFileSync(file, 'utf8') !== text) throw Error('Artifact verification failed')
}

async function writeContained(directory, input, signal) {
  const runtime = dirname(process.execPath)
  const request = container(runtime, { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: 'NUL' }, [runtime], [directory])
  const command = [process.execPath, '-e', '(' + writeText.toString() + ')()'].map(quote).join(' ')
  const result = await execute({ ...request, command, timeoutMs: 30000 }, JSON.stringify(input), signal)
  if (result.exitCode || result.stderr) throw Error('Artifact creation failed')
}

export function createArtifactExclusive(directory, name, text, signal) {
  return writeContained(directory, { file: join(directory, name), text }, signal)
}

export function writeAuditFile(directory, name, text, { existing, append }) {
  if (append && !text.endsWith('\n')) text += '\n'
  return writeContained(directory, { file: join(directory, name), text, existing, append })
}

// Only this fixed program gets the project record mount. Never run worker commands here.
function checkpointIO() {
  const fs = require('node:fs')
  const data = fs.readFileSync(0)
  const file = 'checkpoint.json'
  if (data.length) {
    const temp = '.checkpoint-' + require('node:crypto').randomUUID()
    fs.writeFileSync(temp, data, { flag: 'wx', flush: true })
    try { fs.renameSync(temp, file) }
    catch (error) { fs.unlinkSync(temp); throw error }
  }
  process.stdout.write(fs.readFileSync(file))
}

export async function checkpointFile(a, directory, signal, data) {
  const request = policy(a, false)
  request.workingDirectory = directory
  request.filesystem = {
    readonlyPaths: [dirname(process.execPath), ...(data ? [] : [directory])],
    readwritePaths: data ? [directory] : [],
  }
  const command = [process.execPath, '-e', '(' + checkpointIO.toString() + ')()'].map(quote).join(' ')
  const result = await execute({ ...request, command, timeoutMs: 30000 }, data, signal)
  if (result.exitCode || (data && result.stdout !== data)) throw Error('Checkpoint file unavailable')
  return result
}

export function commitGit(a) {
  return async (args, { env, stdin } = {}) => {
    const request = policy(a, true)
    Object.assign(request.environment, env)
    const result = await execute({ ...request,
      command: [gitExe, ...args].map(quote).join(' '), timeoutMs: 30000 }, stdin)
    if (result.exitCode !== 0 || result.stderr) {
      throw Object.assign(Error(result.stderr || 'Git exited ' + result.exitCode), { status: result.exitCode })
    }
    return result.stdout
  }
}
