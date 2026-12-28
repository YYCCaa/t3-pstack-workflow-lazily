import { aim, choose, drift, install, open, picked, sourceFolder, workerBranch } from './landing.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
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

const inspect = project => {
  const options = {
    cwd: project, windowsHide: true, stdio: 'pipe', encoding: 'utf8', timeout: gitTimeout,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), GIT_TERMINAL_PROMPT: '0' },
  }
  const git = (...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], options).trimEnd()
  const attempt = (...args) => { try { return git(...args) } catch { return '' } }
  const common = realpathSync.native(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
  return { options, git, attempt, common, installed: existsSync(join(common, 'pstack', 'config.json')) }
}
const said = error => String(error.stderr || error.message).trim().slice(0, 300)

// The branch on a remote that this local one follows, or the one with the same name on origin.
function counterpart({ git, attempt }, branch) {
  const remotes = git('remote').split('\n').filter(Boolean)
  const remote = attempt('config', '--get', 'branch.' + branch + '.remote'), merge = attempt('config', '--get', 'branch.' + branch + '.merge')
  const [from, name] = remotes.includes(remote) && merge.startsWith('refs/heads/') ? [remote, merge.slice('refs/heads/'.length)] : ['origin', branch]
  return remotes.includes(from) ? { remote: from, name, ref: 'refs/remotes/' + from + '/' + name, label: from + '/' + name } : undefined
}
const count = ({ git }, local, other) => { const [ahead, behind] = git('rev-list', '--left-right', '--count', local + '...' + other).split(/\s+/).map(Number); return { ahead, behind } }
const exists = ({ attempt }, ref) => !!attempt('rev-parse', '--quiet', '--verify', ref)

// A home of a worker is not a branch to build on. Its owner may still rewrite it.
function workerHomes({ git, common }, project) {
  const roots = [project, dirname(common)].flatMap(root => ['worktrees', '.audit'].map(name => realTarget(join(root, name)) + sep))
  return git('worktree', 'list', '--porcelain').split('\n\n').map(entry => entry.split('\n'))
    .filter(rows => roots.some(root => (resolve(rows[0].slice('worktree '.length)) + sep).startsWith(root)))
    .map(rows => rows.find(row => row.startsWith('branch '))?.slice('branch refs/heads/'.length)).filter(Boolean)
}

// What the main chat shows the user when they have not named a branch.
export function listSources(project, thread) {
  const repo = inspect(project), { git, attempt, installed } = repo
  const gate = installed && open(project)
  const sources = gate ? gate.sources : [], homes = new Set(workerHomes(repo, project))
  const branches = new Map()
  for (const row of git('for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(committerdate:short)%00%(subject)', 'refs/heads', 'refs/remotes/origin').split('\n')) {
    if (!row) continue
    const [ref, date, subject] = row.split('\0')
    const remote = ref.startsWith('refs/remotes/'), branch = ref.slice(remote ? 'refs/remotes/origin/'.length : 'refs/heads/'.length)
    if (branch === 'HEAD' || homes.has(branch) || workerBranch.test(branch) || remote && branches.has(branch)) continue
    branches.set(branch, { branch, last: date + ' ' + subject, ...(remote && { remote: 'origin' }), ...(sources.includes(branch) && { source: true }) })
  }
  return { source: gate ? picked(gate, thread) : undefined, checkedOut: attempt('symbolic-ref', '--quiet', '--short', 'HEAD') || undefined, branches: [...branches.values()],
    next: 'Ask the user which branch this work is based on, unless they already named it. Then run source BRANCH "their exact words".' }
}

// Starts a chat on the branch its user named. Brings in what the remote has on top, and protects the branch.
export function pickSource(project, { thread, branch, words, from }) {
  if (!existsSync(join(project, '.git'))) throw Error('A source branch requires a Git repository at the T3 project root')
  const repo = inspect(project), { git, attempt, common } = repo
  return locked(join(common, 'pstack-homes.lock'), () => {
    exclude(common)
    try { git('check-ref-format', '--branch', branch) } catch { throw Error(branch + ' is not a branch name') }
    const local = 'refs/heads/' + branch, notes = []
    if (workerBranch.test(branch) || workerHomes(repo, project).includes(branch))
      throw Error(branch + ' belongs to a worker. Ask the user for the name of a new branch, then run source NEW "their words" --from ' + branch)
    let other = counterpart(repo, branch)
    if (other) try {
      git('fetch', '--no-write-fetch-head', '--no-tags', other.remote, '+refs/heads/' + other.name + ':' + other.ref)
    } catch (error) {
      if (!/couldn't find remote ref/i.test(said(error))) notes.push('Could not reach ' + other.remote + ', so newer commits there are unknown: ' + said(error))
      other = undefined
    }
    if (other && !exists(repo, other.ref)) other = undefined
    if (exists(repo, local)) {
      if (from) throw Error(branch + ' already exists. Leave out --from to work on it')
    } else if (from) {
      const start = attempt('rev-parse', '--verify', '--end-of-options', from + '^{commit}')
      if (!start) throw Error('There is no ' + from + ' to start from')
      git('branch', '--no-track', branch, start)
    } else if (other) git('branch', '--no-track', branch, other.ref)
    else throw Error('There is no branch ' + branch + '. Run source alone to list them. For a new branch, add --from with the branch it starts from')
    const { ahead, behind } = other ? count(repo, local, other.ref) : {}
    if (behind && !ahead) {
      const holder = git('worktree', 'list', '--porcelain').split('\n\n').map(entry => entry.split('\n')).find(rows => rows.includes('branch ' + local))?.[0].slice('worktree '.length)
      // These commits are already published, so they need no review. The gate accepts them below.
      const quiet = ['-c', 'core.hooksPath=/dev/null']
      try {
        if (holder && existsSync(holder)) git('-C', holder, ...quiet, 'merge', '--ff-only', '--no-overwrite-ignore', '--quiet', other.ref)
        else git(...quiet, 'update-ref', local, other.ref, git('rev-parse', local))
      } catch (error) { throw Error(other.label + ' has ' + behind + ' newer commits, and Git could not bring them into ' + (holder ?? branch) + '. Nothing was picked. Show the user this: ' + said(error)) }
      notes.push('Brought in ' + behind + ' newer commits from ' + other.label + '.')
    }
    if (behind && ahead) notes.push(branch + ' and ' + other.label + ' both have commits the other lacks (' + ahead + ' here, ' + behind + ' there). Tell the user. Make the first task merging ' + other.label + ' into ' + branch + ' through a worker and Landing.')
    install(project, branch)
    const at = aim(open(project), branch), tip = git('rev-parse', local)
    if (at.last() !== tip && other && attempt('merge-base', tip, other.ref) === tip) at.remember(tip)
    for (const found of [drift(at), sourceFolder(at)]) if (found) notes.push(found + '.')
    choose(at, thread, branch, words)
    const folder = git('worktree', 'list', '--porcelain').split('\n\n').map(entry => entry.split('\n')).find(rows => rows.includes('branch ' + local))?.[0].slice('worktree '.length)
    const guides = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].filter(name => exists(repo, branch + ':' + name))
    return { source: branch, tip, folder, notes,
      next: 'Tell the user this chat works on ' + branch + '. New workers start from it and their work lands on it.' +
        (guides.length ? ' Read ' + guides.map(name => folder ? name : 'git show ' + branch + ':' + name).join(', ') + (folder ? ' in ' + folder : '') + ' first.' : '') }
  }, 3 * gitTimeout)
}

export const unpicked = 'This chat has no source branch yet. If the user already named the branch this work is based on, run source BRANCH "their exact words" with the continuity CLI. ' +
  'If they did not, ask them now, with the branch names as the choices. Never choose for them. Run source alone to list the branches'

// Implementers need the pick of their main chat. Checked before a delegation, so no worker is started in vain.
export function needsPick(project, role, thread) {
  if (role !== 'implementation' || !project || !existsSync(join(project, '.git'))) return false
  const { attempt, installed } = inspect(project)
  // Without any commit there is no branch to pick. Registration explains that.
  if (!attempt('for-each-ref', '--count=1', 'refs/heads', 'refs/remotes')) return false
  return !installed || !picked(open(project), thread)
}

export function createHome(project, { path, branch }, parent) {
  if (!existsSync(join(project, '.git'))) {
    if (branch) throw Error('Implementation requires a Git repository at the T3 project root')
    mkdirSync(path, { recursive: true })
    return
  }
  const { options, git, attempt, common } = inspect(project)
  return locked(join(common, 'pstack-homes.lock'), () => {
    exclude(common)
    const installed = existsSync(join(common, 'pstack', 'config.json'))
    let note
    if (installed) {
      install(project)
      const repo = open(project)
      for (const source of repo.sources) for (const found of [drift(aim(repo, source)), sourceFolder(aim(repo, source))]) if (found) note = (note ?? '') + ' ' + found + '.'
    }
    if (!branch) {
      mkdirSync(path, { recursive: true })
      return note
    }
    if (!attempt('for-each-ref', '--count=1', 'refs/heads', 'refs/remotes')) throw Error('This repository has no commits yet. Make the first commit, then register again')
    const source = installed && picked(open(project), parent)
    if (!source) throw Error('Your main chat has no source branch, so there is nothing to start from. Report this to it: ' + unpicked)
    if (existsSync(join(path, '.git'))) {
      resumeInitialization(path, common, branch, git, options)
      const [root, repo] = git('-C', path, 'rev-parse', '--path-format=absolute', '--show-toplevel',
        '--git-common-dir').split(/\r?\n/)
      if (!sameCheckout(resolve(root), path) || !sameCheckout(resolve(repo), common))
        throw Error('Unexpected repository at worker home')
    } else if (git('branch', '--list', '--format=%(refname)', branch)) {
      git('worktree', 'add', path, branch)
    } else {
      git('worktree', 'add', '--track', '-b', branch, path, source)
    }
    // Git's upstream says where this work lands. A registration that was cut off may have left it out.
    if (!attempt('for-each-ref', '--format=%(upstream)', 'refs/heads/' + branch)) git('branch', '--quiet', '--set-upstream-to=' + source, branch)
    return note
  }, 3 * gitTimeout)
}
