import { drift, install, mainFolder, open } from './landing.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { locked, sameCheckout } from './store.mjs'
import { realTarget } from './writes.mjs'

export function workerHome(project, role, thread) {
  const [, id, request] = /^thread:delegated-task:command%3Amcp%3A([^%]+)%3Adelegate-task%3A(.+)$/.exec(thread)
  const raw = id + '-' + request
  const name = /^[a-z0-9_-]{1,80}$/.test(raw) ? raw :
    raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 67) + '-' +
      createHash('sha256').update(thread).digest('hex').slice(0, 12)
  return role === 'implementation'
    ? { path: realTarget(join(project, 'worktrees', name)), branch: 't3/' + name }
    : { path: realTarget(join(project, '.audit', role, name)) }
}

function exclude(common) {
  const info = join(common, 'info')
  const file = join(info, 'exclude')
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []
  const missing = ['/worktrees/', '/.audit/'].filter(rule => !lines.includes(rule))
  if (!missing.length) return
  mkdirSync(info, { recursive: true })
  appendFileSync(file, '\n' + missing.join('\n') + '\n')
}

const gitTimeout = 5 * 60_000

function resumeInitialization(path, common, branch, git, options) {
  const file = join(path, '.git')
  if (!statSync(file).isFile()) return
  const pointer = /^gitdir: (.+)$/m.exec(readFileSync(file, 'utf8'))
  if (!pointer) return
  const admin = resolve(path, pointer[1])
  const lock = join(admin, 'locked')
  if (!sameCheckout(dirname(admin), join(common, 'worktrees')) ||
      !existsSync(lock) || readFileSync(lock, 'utf8').trim() !== 'initializing') return

  // Git can publish the worktree pointer before HEAD and commondir exist.
  for (const [name, content] of [['gitdir', file], ['commondir', '../..'], ['HEAD', 'ref: refs/heads/' + branch]]) {
    const entry = join(admin, name)
    const current = existsSync(entry) && readFileSync(entry, 'utf8').trim()
    if (!current || (name === 'HEAD' && /^0+$/.test(current))) writeFileSync(entry, content + '\n')
  }
  if (!existsSync(join(admin, 'index'))) {
    rmSync(join(admin, 'index.lock'), { force: true })
    git('-C', path, 'read-tree', 'HEAD')
  }
  const missing = git('-C', path, 'ls-files', '--deleted', '-z')
  if (missing) execFileSync('git', ['-C', path, 'checkout-index', '--stdin', '-z'], { ...options, input: missing })
  git('worktree', 'unlock', path)
}

function bootstrap(git, main) {
  const backup = 'refs/remotes/origin/' + main
  const ref = 'refs/heads/' + main
  git('fetch', '--no-write-fetch-head', '--no-tags', 'origin', '+' + ref + ':' + backup)
  const local = git('branch', '--list', '--format=%(objectname)', main)
  if (!local) {
    git('branch', '--no-track', main, backup)
    return
  }
  const incoming = git('rev-parse', backup)
  if (local === incoming) return
  const [ahead, behind] = git('rev-list', '--left-right', '--count', local + '...' + incoming).split(/\s+/).map(Number)
  if (ahead) return ' Kept local ' + main + (behind ? ' (diverged from origin).' : ' (ahead of origin).')
  const holder = git('worktree', 'list', '--porcelain').split('\n\n').find(w => w.split('\n').includes('branch ' + ref))
  if (!holder) {
    git('update-ref', ref, incoming, local)
    return
  }
  const root = holder.split('\n')[0].slice('worktree '.length)
  if (git('-C', root, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
    return ' Kept local ' + main + ' because its worktree is dirty.'
  try { git('-C', root, 'merge', '--ff-only', '--no-overwrite-ignore', incoming) } catch (error) {
    return ' Kept local ' + main + ' because Git could not update it: ' + String(error.stderr || error.message).trim().slice(0, 300)
  }
}

function localBase(project, common, git, env) {
  const file = join(common, 'pstack', 'config.json')
  let main, note
  if (existsSync(file)) main = JSON.parse(readFileSync(file, 'utf8')).main
  else {
    if (git('remote').split('\n').includes('origin')) {
      const remote = git('ls-remote', '--symref', 'origin', 'HEAD')
      main = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(remote)?.[1]
      if (!main && remote) throw Error('Cannot determine the default branch of origin')
      if (main) note = bootstrap(git, main)
    }
    if (!main) {
      const heads = git('for-each-ref', '--format=%(refname:strip=2)', 'refs/heads').split('\n').filter(Boolean)
      const chosen = git('config', '--default', '', '--get', 'pstack.main')
      if (chosen && !heads.includes(chosen)) throw Error('pstack.main names ' + chosen + ', which is not a local branch')
      main = chosen || ['main', 'master'].find(name => heads.includes(name))
      if (!main && heads.length === 1) main = heads[0]
      if (!main && heads.length) throw Error('Cannot tell which branch is the main one. Ask the user, then run: git config pstack.main BRANCH')
    }
  }
  if (main) {
    install(project, main, env)
    for (const found of [drift(project), mainFolder(open(project))]) if (found) note = (note ?? '') + ' ' + found + '.'
  }
  return { base: main ? 'refs/heads/' + main : 'HEAD', note }
}

export function createHome(project, { path, branch }) {
  const options = {
    cwd: project, windowsHide: true, stdio: 'pipe', encoding: 'utf8', timeout: gitTimeout,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  }
  const git = (...args) => execFileSync('git', args, options).trimEnd()
  if (!existsSync(join(project, '.git'))) {
    if (branch) throw Error('Implementation requires a Git repository at the T3 project root')
    mkdirSync(path, { recursive: true })
    return
  }
  const commonPath = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const common = realpathSync.native(commonPath)
  return locked(join(common, 'pstack-homes.lock'), () => {
    exclude(common)
    const { base, note } = localBase(project, common, git, options.env)
    if (!branch) {
      mkdirSync(path, { recursive: true })
      return note
    }
    if (existsSync(join(path, '.git'))) {
      resumeInitialization(path, common, branch, git, options)
      const [root, repo] = git('-C', path, 'rev-parse', '--path-format=absolute', '--show-toplevel',
        '--git-common-dir').split(/\r?\n/)
      if (!sameCheckout(resolve(root), path) || !sameCheckout(resolve(repo), common))
        throw Error('Unexpected repository at worker home')
    } else if (git('branch', '--list', '--format=%(refname)', branch)) {
      git('worktree', 'add', path, branch)
    } else {
      // Checked last, because localBase may have just fetched the first branch.
      try { git('rev-parse', '--quiet', '--verify', base) } catch {
        throw Error('This repository has no commits yet. Make the first commit, then register again')
      }
      git('worktree', 'add', '--no-track', '-b', branch, path, base)
    }
    return note
  }, 3 * gitTimeout)
}
