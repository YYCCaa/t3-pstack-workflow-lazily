import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { locked, sameCheckout } from './store.mjs'
import { realTarget } from './writes.mjs'

export function workerHome(project, role, thread) {
  const [, id, request] = /^thread:delegated-task:command%3Amcp%3A([^%]+)%3Adelegate-task%3A(.+)$/.exec(thread)
  const raw = id + '-' + request
  const name = /^[a-z0-9_-]{1,80}$/.test(raw) ? raw :
    raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 67) + '-' +
      createHash('sha256').update(thread).digest('hex').slice(0, 12)
  return role === 'implementation'
    ? { path: join(project, 'worktrees', name), branch: 't3/' + name }
    : { path: join(project, '.audit', role, name) }
}

function exclude(common) {
  const info = join(common, 'info')
  const file = join(info, 'exclude')
  if (!sameCheckout(realTarget(file), file) || lstatSync(file, { throwIfNoEntry: false })?.nlink > 1)
    throw Error('Expected a local Git exclude file')
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []
  const missing = ['/worktrees/', '/.audit/'].filter(rule => !lines.includes(rule))
  if (!missing.length) return
  mkdirSync(info, { recursive: true })
  appendFileSync(file, '\n' + missing.join('\n') + '\n')
}

const gitTimeout = 5 * 60_000

export function createHome(project, { path, branch }) {
  if (!sameCheckout(realTarget(path), path)) throw Error('Worker home cannot follow a link')
  const git = (...args) => execFileSync('git', args, {
    cwd: project, windowsHide: true, stdio: 'pipe', encoding: 'utf8', timeout: gitTimeout,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  }).trimEnd()
  if (!existsSync(join(project, '.git'))) {
    if (branch) throw Error('Implementation requires a Git repository at the T3 project root')
    mkdirSync(path, { recursive: true })
    return
  }
  const [checkout, commonPath] = git('rev-parse', '--is-inside-work-tree', '--path-format=absolute',
    '--git-common-dir').split(/\r?\n/)
  const common = realpathSync.native(commonPath)
  return locked(join(common, 'pstack-homes.lock'), () => {
    if (checkout === 'true') exclude(common)
    if (!branch) {
      mkdirSync(path, { recursive: true })
      return
    }
    const origin = git('remote').split(/\r?\n/).includes('origin')
    if (existsSync(join(path, '.git'))) {
      const [root, repo, admin] = git('-C', path, 'rev-parse', '--path-format=absolute', '--show-toplevel',
        '--git-common-dir', '--absolute-git-dir').split(/\r?\n/)
      if (!sameCheckout(resolve(root), path) || !sameCheckout(resolve(repo), common))
        throw Error('Unexpected repository at worker home')
      const lock = join(admin, 'locked')
      if (existsSync(lock) && readFileSync(lock, 'utf8').trim() === 'initializing') {
        if (!existsSync(join(admin, 'index'))) {
          rmSync(join(admin, 'index.lock'), { force: true })
          git('-C', path, 'read-tree', '--reset', '-u', 'HEAD')
        }
        git('worktree', 'unlock', path)
      }
    } else if (git('branch', '--list', '--format=%(refname)', branch)) {
      git('worktree', 'add', path, branch)
    } else {
      let base = 'HEAD'
      if (origin) {
        const ref = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(git('ls-remote', '--symref', 'origin', 'HEAD'))?.[1]
        if (!ref) throw Error('Cannot determine the default branch of origin')
        base = 'refs/remotes/origin/' + ref
        git('fetch', '--no-write-fetch-head', '--no-tags', 'origin', '+refs/heads/' + ref + ':' + base)
      }
      git('worktree', 'add', '--no-track', '-b', branch, path, base)
    }
    return origin ? undefined : ' No origin remote. This worktree uses the project HEAD.'
  }, 3 * gitTimeout)
}
