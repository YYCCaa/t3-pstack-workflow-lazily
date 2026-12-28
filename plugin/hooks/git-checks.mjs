import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function git(cwd, args, input = '') {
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

// The branches that count as finished work. Work inside any of them is safe to remove.
function cleanupBases(repo) {
  const config = resolve(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'pstack/config.json')
  if (existsSync(config)) {
    const { main, sources = [main] } = JSON.parse(readFileSync(config, 'utf8'))
    if (sources.length) return sources.map(source => git(repo, ['rev-parse', '--verify', 'refs/heads/' + source + '^{commit}']))
  }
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
  for (const ref of candidates) if (refs.has(ref)) return [refs.get(ref)]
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
      '--ignore-submodules=none',
    ])
  ) {
    throw Error('Worktree has changes or untracked files')
  }
  const head = git(target, ['rev-parse', '--verify', 'HEAD'])
  // --is-ancestor says no with an exit code, which throws here.
  const landed = cleanupBases(repo).some(base => { try { git(repo, ['merge-base', '--is-ancestor', head, base]); return true } catch (error) { if (error.status !== 1) throw error; return false } })
  if (!landed) throw Error('Worktree holds commits that are in no source branch')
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

const settingsPath =
  /^repos\/[^/]+\/[^/]+(?:\/(?:rulesets(?:\/[^/]+)?|transfer|collaborators\/[^/]+|keys(?:\/[^/]+)?|actions\/permissions(?:\/.*)?|branches\/.+\/(?:protection(?:\/.*)?|rename)))?$/i
const deletablePath = /^repos\/[^/]+\/[^/]+\/(?:git\/refs\/heads\/.+|releases\/[^/]+)$/i

function changesApi(args) {
  let endpoint, method, data
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const verb = /^(?:-X=?|--method(?:=|$))(.*)$/.exec(arg)
    if (verb) method = (verb[1] || args[++i])?.toUpperCase()
    else if (/^(?:-[fF]|--(?:raw-field|field|input)(?:=|$))/.test(arg)) {
      data = true
      if (/^(?:-[fF]|--(?:raw-field|field|input))$/.test(arg)) i++
    } else if (/^(?:-H|-q|-t|--header|--hostname|--cache|--jq|--template|--preview)$/.test(arg)) i++
    else if (!arg.startsWith('-')) endpoint ??= arg
  }
  const path = endpoint?.split('?')[0].replace(/^https:\/\/api\.github\.com\//i, '').replace(/^\/|\/$/g, '')
  if (path === 'graphql')
    return /\b(?:deleteRef|createRepositoryRuleset|createBranchProtectionRule|(?:update|delete|archive|unarchive)(?:Repository|RepositoryRuleset|BranchProtectionRule))\b/.test(args.join(' '))
  method ??= data ? 'POST' : 'GET'
  return (method === 'DELETE' && deletablePath.test(path)) ||
    (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && settingsPath.test(path))
}

function changesRemote(args, start) {
  const command = []
  for (let i = start; i < args.length && command.length < 3; i++) {
    const arg = args[i]
    if (arg === '-R' || arg === '--repo') i++
    else if (arg === 'api' && !command.length) return changesApi(args.slice(i + 1))
    else if (!arg.startsWith('-')) command.push(arg)
  }
  const gh = command.join(' ')
  if (/^repo (?:delete|edit|rename|archive|unarchive|deploy-key (?:add|delete))(?: |$)/i.test(gh)) return true
  if (/^release delete(?: |$)/i.test(gh)) return true
  return /^pr (?:merge|close)(?: |$)/.test(gh) &&
    args.slice(start).some(arg => /^(?:-[amrs]*d[amrs]*|--delete-branch)(?:=true)?$/.test(arg))
}

function deletesRef(args) {
  if (args.some(arg => (arg.length >= 4 && '--dry-run'.startsWith(arg)) || /^-[qvud]*n[qvud]*$/.test(arg))) return false
  return args.some(arg => /^(?::.|-[qvu]*d)/.test(arg) ||
    (arg.length > 3 && ['--delete', '--prune'].some(flag => flag.startsWith(arg))))
}

function checkShell(exe, words, raw, start) {
  const flag = exe === 'cmd' ? /^\/c$/i
    : exe === 'pwsh' || exe === 'powershell' ? /^-(?:c|command)$/i
    : /^-[a-z]*c$/
  for (let i = start; i < words.length; i++) {
    if (!flag.test(words[i])) continue
    // Strip only the outer quotes so quoted messages stay one argument.
    const script = /^(["'])(.*)\1$/s.exec(raw[i + 1])
    if (script) assertRemoteKept(script[2])
    return
  }
}

export function assertRemoteKept(command) {
  if (!/\b(?:git|gh)\b/i.test(command)) return
  const plain = command.replace(/[\\\x60]\r?\n/g, '')
  for (const part of plain.match(/(?:"[^"]*"|'[^']*'|[^;&|\r\n'"])+/g) ?? []) {
    const raw = part.match(/(?:"[^"]*"|'[^']*'|[^\s'")])+/g) ?? []
    const words = raw.map(word => word.replace(/['"\x60]/g, ''))
    let git = false
    for (const [i, word] of words.entries()) {
      const exe = /(?:^|[/\\({])(gh|git|bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?$/i.exec(word)?.[1].toLowerCase()
      if (exe === 'git') git = true
      else if (git && word === 'stash') git = false
      else if (exe && exe !== 'gh') checkShell(exe, words, raw, i + 1)
      else if (exe === 'gh' ? changesRemote(words, i + 1) : git && word === 'push' && deletesRef(words.slice(i + 1)))
        throw Error('This deletes or reconfigures the remote repository. Ask the user to do it themselves')
      if (word === 'push') git = false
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
