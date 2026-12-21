import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, parse } from 'node:path'
import { sameCheckout, within } from '../continuity/store.mjs'
import { supportedConfig } from './commit.mjs'

export const gitRoot = 'C:\\Program Files\\Git'
export const gitExe = join(gitRoot, 'mingw64/bin/git.exe')
const resolved = realpathSync.native

export function verifyFiles(path) {
  const entry = lstatSync(path)
  if (entry.isSymbolicLink() || !sameCheckout(resolved(path), path))
    throw Error('Redirected path in sandbox')
  if (entry.isDirectory()) {
    for (const name of readdirSync(path)) verifyFiles(join(path, name))
  } else if (!entry.isFile() || entry.nlink !== 1) {
    throw Error('Unsupported file or hard link in sandbox')
  }
}

export function checkedRoot(path) {
  if (!isAbsolute(path) || path.startsWith('\\\\') || !sameCheckout(resolved(path), path)
      || lstatSync(path).isSymbolicLink() || !statSync(path).isDirectory())
    throw Error('Expected a local canonical directory')
  const drive = parse(path).root.slice(0, 2)
  const info = execFileSync(join(process.env.SystemRoot, 'System32/fsutil.exe'),
    ['fsinfo', 'volumeinfo', drive], { encoding: 'utf8', windowsHide: true })
  if (!/\bNTFS\b/i.test(info)) throw Error('Local NTFS required')
  return path
}

export function git(cwd, empty, ...args) {
  const output = execFileSync(gitExe, ['-c', 'core.hooksPath=' + empty, '-c', 'core.fsmonitor=false',
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'submodule.recurse=false', ...args], {
    cwd, windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    env: { SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL',
      GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '' },
    encoding: 'utf8', stdio: 'pipe',
  })
  return output.trimEnd()
}

export function prepare({ repo, directory, workerId, base, resume = false }) {
  if (!/^[a-f0-9]{32}$/.test(workerId)) throw Error('Invalid worker ID')
  checkedRoot(repo)
  checkedRoot(directory)
  const empty = join(directory, 'empty')
  mkdirSync(empty, { recursive: true })
  const host = (...args) => git(repo, empty, ...args)
  const root = resolved(host('rev-parse', '--show-toplevel'))
  const commonDir = checkedRoot(resolved(host('rev-parse', '--path-format=absolute', '--git-common-dir')))
  if (!sameCheckout(repo, root) || host('rev-parse', '--show-ref-format') !== 'files')
    throw Error('Expected a repository root with files refs')
  const entries = host('config', '--local', '--no-includes', '--null', '--list').split('\0')
  for (const entry of entries.filter(Boolean)) {
    const [key, value] = entry.split('\n')
    if (!supportedConfig.some(pattern => pattern.test(key)) ||
      (/^remote\..+\.(url|pushurl)$/.test(key) && /:\/\/[^/]*@|[?#]/.test(value)))
      throw Error('Unsupported Git configuration')
  }
  const cwd = join(directory, 'checkout')
  const ref = 'refs/heads/workers/' + workerId + '/run'
  const inventory = () => host('worktree', 'list', '--porcelain', '-z').split('\0\0')
    .map(entry => entry.split('\0')).filter(fields => fields[0].startsWith('worktree '))
  const existing = inventory().find(([path]) => {
    const other = path.slice(9).replaceAll('/', '\\')
    if (sameCheckout(other, cwd)) return true
    if (within(other, directory) || within(directory, other)) throw Error('Overlapping worktrees')
    return false
  })
  if (existing) verifyFiles(cwd)
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw Error('Expected a pinned commit')
  if (!existing) {
    if (resume) throw Error('Missing preserved worktree')
    if (host('ls-tree', '-r', base).split('\n').some(line => /^(120000|160000) /.test(line)))
      throw Error('Symlinks and submodules are unsupported')
    host('worktree', 'add', '--quiet', '-b', ref.slice(11), cwd, base)
  }
  checkedRoot(cwd)
  const child = (...args) => git(cwd, empty, ...args)
  const gitDir = checkedRoot(resolved(child('rev-parse', '--absolute-git-dir')))
  const listed = inventory().filter(([path]) => sameCheckout(resolved(path.slice(9)), cwd))
  if (listed.length !== 1 || !listed[0].includes('branch ' + ref)
    || !sameCheckout(resolved(child('rev-parse', '--show-toplevel')), cwd)
    || !sameCheckout(resolved(child('rev-parse', '--path-format=absolute', '--git-common-dir')), commonDir)
    || !within(join(commonDir, 'worktrees'), gitDir) || child('symbolic-ref', 'HEAD') !== ref
    || child('rev-parse', 'HEAD') !== base) throw Error('Worktree identity changed')
  const refDir = join(commonDir, 'refs/heads/workers', workerId)
  const logDir = join(commonDir, 'logs/refs/heads/workers', workerId)
  for (const dir of [refDir, logDir]) {
    mkdirSync(dir, { recursive: true })
    checkedRoot(dir)
  }
  return { cwd, workerId, ref, commonDir, gitDir, refDir, logDir, empty, expectedTip: base }
}
