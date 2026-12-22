import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function git(cwd, args, input = '') {
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
  }
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|GRAFT_FILE)$/i.test(key))
      delete env[key]
  }
  return execFileSync('git', args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    windowsHide: true,
    stdio: 'pipe',
  }).trimEnd()
}

function cleanupBase(repo) {
  const refs = new Map(
    git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin', 'refs/heads'])
      .split('\n')
      .map((line) => line.split(' ')),
  )
  const remote =
    git(repo, ['remote']).split('\n').includes('origin') ||
    [...refs.keys()].some((ref) => ref.startsWith('refs/remotes/origin/'))
  const candidates = remote
    ? ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']
    : ['refs/heads/main', 'refs/heads/master']
  for (const ref of candidates) if (refs.has(ref)) return refs.get(ref)
  throw Error('Cannot establish a cleanup base')
}

export function assertCleanWorktree(repo, absoluteTarget) {
  if (arguments.length !== 2 || !isAbsolute(absoluteTarget))
    throw Error('Expected one absolute worktree path')
  const target = realpathSync(absoluteTarget)
  const entries = git(repo, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')
  const entry = entries.slice(1).find((row) => {
    const path = row.split('\0')[0].slice('worktree '.length)
    return path && resolve(path) === target
  })
  if (
    !entry ||
    /\0(?:locked|prunable)(?: |\0|$)/.test(entry) ||
    realpathSync(git(target, ['rev-parse', '--show-toplevel'])) !== target ||
    realpathSync(git(target, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) !==
      realpathSync(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  ) {
    throw Error('Expected an unlocked linked worktree of this repository')
  }
  if (
    git(target, [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=all',
      '--ignored',
      '--ignore-submodules=none',
    ])
  ) {
    throw Error('Worktree has changes, untracked files or ignored files')
  }
  const head = git(target, ['rev-parse', '--verify', 'HEAD'])
  const base = cleanupBase(repo)
  git(repo, ['merge-base', '--is-ancestor', head, base])
  const log = git(target, ['rev-list', '--walk-reflogs', 'HEAD'])
  const shared = git(repo, ['rev-list', '--walk-reflogs', '--branches'])
  const revisions = [
    head,
    log,
    ...shared
      .split('\n')
      .filter(Boolean)
      .map((id) => '^' + id),
  ]
  const unique = git(
    target,
    ['rev-list', '--count', '--not', '--branches', '--tags', '--remotes', '--stdin'],
    revisions.filter(Boolean).join('\n') + '\n',
  )
  if (unique !== '0') throw Error('Worktree contains commits reachable only through its HEAD reflog')
}

function fullOid(value) {
  return (
    typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) && !/^0+$/.test(value)
  )
}

export function assertVerified(repo, verifiedHead, verifiedBase, currentHead, currentBase) {
  if (
    !fullOid(verifiedHead) ||
    !fullOid(verifiedBase) ||
    verifiedHead !== currentHead ||
    verifiedBase !== currentBase
  ) {
    throw Error('Verification requires the exact current head and base commit IDs')
  }
  for (const id of [currentHead, currentBase]) {
    if (git(repo, ['rev-parse', '--verify', id + '^{commit}']) !== id)
      throw Error('Expected a full commit ID')
  }
}

function forcesPush(token) {
  if (token.startsWith('+') || /^-[^-]*f/.test(token)) return true
  if (!token.startsWith('--') || token === '--') return false
  const name = token.split('=')[0]
  return name.startsWith('--force') || '--force'.startsWith(name) || '--mirror'.startsWith(name)
}

export function assertLease(command) {
  if (typeof command !== 'string' || !command.trim()) throw Error('Expected a command')
  const plain = command.replace(/[\\\x60]\r?\n/g, '').replace(/['"\x60\\]/g, '')
  if (!/\bpush\b/i.test(plain)) return
  for (const part of plain.split(/[;&|\r\n()]/)) {
    const tokens = part.trim().split(/\s+/)
    const push = tokens.findIndex((t) => /^push$/i.test(t))
    if (push < 0) continue
    for (const token of tokens.slice(push + 1)) {
      if (/^--force-with-lease=/.test(token)) {
        const [, ref, oid] = /^--force-with-lease=(refs\/heads\/[^:]+):([a-f0-9]+)$/.exec(token) ?? []
        if (!fullOid(oid)) throw Error('Expected --force-with-lease=refs/heads/<branch>:<full OID>')
        git(process.cwd(), ['check-ref-format', ref])
      } else if (forcesPush(token)) {
        throw Error('Only an explicit branch and full OID lease may force a push')
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , action, ...args] = process.argv
    const check = new Map([
      ['clean', assertCleanWorktree],
      ['lease', assertLease],
      ['verified', assertVerified],
    ]).get(action)
    if (!check || args.length !== check.length)
      throw Error(
        'Expected clean REPO TARGET, lease COMMAND or verified REPO VERIFIED_HEAD VERIFIED_BASE CURRENT_HEAD CURRENT_BASE',
      )
    check(...args)
    console.log('ok')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
