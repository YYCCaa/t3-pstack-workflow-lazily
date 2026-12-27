// Lands reviewed branches on local main. The reference-transaction hook calls `gate` and saves the log of a branch before Git deletes it.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const zero = /^0+$/

function run(cwd, args, options = {}) {
  const result = spawnSync('git', ['-C', cwd, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, ...options })
  if (result.error) throw result.error
  return result
}
function git(cwd, ...args) {
  const result = run(cwd, args)
  if (result.status) throw Error((result.stderr || result.stdout).trim() || 'git ' + args[0] + ' failed')
  return result.stdout.trimEnd()
}
const lines = text => text.split('\n').filter(Boolean)
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const says = (text, min = 8) => typeof text === 'string' && text.trim().length >= min

function writeJson(file, value) {
  const next = file + '.' + process.pid
  writeFileSync(next, JSON.stringify(value, null, 2) + '\n')
  place(next, file)
}

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const busy = error => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
function place(from, to) {
  for (let tries = 0; ; tries++) try { return renameSync(from, to) } catch (error) { if (!busy(error) || tries > 40) throw error; pause(50) }
}
// Git lists some paths from the current folder and some from the top, so every command runs from the top.
const top = cwd => run(cwd, ['rev-parse', '--show-toplevel']).stdout.trim() || cwd

export function open(cwd) {
  cwd = top(cwd)
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  const dir = join(common, 'pstack')
  if (!existsSync(join(dir, 'config.json'))) throw Error('This repository has no landing gate. Register a worker or run install')
  const { main } = json(join(dir, 'config.json'))
  const ref = 'refs/heads/' + main, file = join(dir, 'main')
  return { cwd, common, dir, main, ref,
    last: () => existsSync(file) && readFileSync(file, 'utf8').trim() || git(cwd, 'rev-parse', ref),
    remember: commit => { writeFileSync(file + '.' + process.pid, commit); place(file + '.' + process.pid, file) } }
}

// Windows treats refs/heads/Main and refs/heads/main as one file, so the pattern matches any case.
const anyCase = text => [...text].map(c => /[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : /[\w/.-]/.test(c) ? c : '\\' + c).join('')

// Git keeps the log of a branch here while it renames the branch.
const renaming = 'logs/refs/.tmp-renamed-log'
// Runs on every ref update, so it starts no process unless main itself moves.
const hook = (main, dir) => `#!/bin/sh
# pstack landing gate. Keep this file. Landing refuses to work without it.
case $1 in prepared|committed) ;; *) exit 0 ;; esac
dir=\${0%/*}/${dir}
while read -r old new ref; do
  case $ref in
  ${anyCase('refs/heads/' + main)}) node "$dir/landing.mjs" gate "$1" "$new" || exit 1 ;;
  refs/heads/*)
    [ "$1" = prepared ] || continue
    case $new in *[!0]*) continue ;; esac
    case $old in *[!0]*) ;; *) old=; [ -f "$dir/../$ref" ] && read -r old < "$dir/../$ref" ;; esac
    [ -n "$old" ] || [ ! -f "$dir/../packed-refs" ] || while read -r at name; do [ "$name" = "$ref" ] && old=$at; done < "$dir/../packed-refs"
    # A rename moves the log away first. Another program may have put an empty one in its place.
    if [ ! -s "$dir/../logs/$ref" ]; then
      [ -z "$old" ] || [ ! -f "$dir/../${renaming}" ] || node "$dir/landing.mjs" gate renaming "$old" "$ref" || :
      continue
    fi
    { echo "= $ref $old"; while IFS= read -r line; do printf '%s\\n' "$line"; done < "$dir/../logs/$ref"; echo .; } >> "$dir/gone.$$" ;;
  esac
done
exit 0
`

const clientHooks = ('applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg ' +
  'commit-msg post-commit pre-rebase post-checkout post-merge pre-auto-gc pre-push post-rewrite sendemail-validate ' +
  'post-index-change pre-receive update post-receive post-update').split(' ')
// Git changes its own behaviour when these exist, so they are forwarded only when the project has them.
const sameName = /^(?!reference-transaction$)[a-z0-9]+(?:-[a-z0-9]+)*$/

function refresh(file, body, executable = false) {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== body) writeFileSync(file, body)
  if (executable && !(statSync(file).mode & 0o111)) chmodSync(file, 0o755)
}

// Empty when unset. Set to nothing means no project hooks at all, which Git itself writes as /dev/null.
const configured = (cwd, env) => {
  const found = run(cwd, ['config', '--path', '--get', 'core.hooksPath'], { env })
  return found.status ? '' : found.stdout.trimEnd().replace(/(?<=.)[\\/]+$/, '') || '/dev/null'
}
// History comes from Git's branch logs. A bare project does not keep them by itself, and Git drops lines after 30 days.
const logging = { 'core.logallrefupdates': 'true', 'gc.refs/heads/*.reflogexpire': 'never', 'gc.refs/heads/*.reflogexpireunreachable': 'never' }
function unset(cwd, env) {
  const found = new Map(lines(run(cwd, ['config', '--get-regexp', '^(core|gc)\\..*(logallrefupdates|reflogexpire.*)$'], { env }).stdout).map(line => line.split(' ')))
  // With "always", Git keeps logs for tags too. A name without a value means true.
  return Object.entries(logging).filter(([name, value]) => !found.has(name) || !(value === 'true' ? /^(?:true|yes|on|always|[1-9]\d*)$/i : /^never$/i).test(found.get(name) ?? 'true'))
}
function verifyHooks(cwd, config, dir, env) {
  const expected = config.previousHooksPath ? join(dir, 'hooks') : ''
  const target = join(expected || join(dir, '..', 'hooks'), 'reference-transaction')
  if (configured(cwd, env) !== expected || !existsSync(target) || !readFileSync(target, 'utf8').endsWith(hook(config.main, expected ? '..' : '../pstack')))
    throw Error('Landing gate is inactive. Register a worker to restore the hooks')
}

// Says so when main moved while the gate was off, for example after another tool reset core.hooksPath.
export function drift(cwd) {
  const repo = open(cwd)
  for (let tries = 0; ; tries++) {
    const now = git(cwd, 'rev-parse', repo.ref), last = repo.last()
    // During a landing, main moves a moment before the hook remembers it. A reviewed move is never drift.
    if (last === now || !refusal(repo, now)) return ''
    if (tries > 5) return `${repo.main} moved from ${last.slice(0, 10)} to ${now.slice(0, 10)} without a review, while the gate was off. ` +
      `Show the user git log ${last.slice(0, 10)}..${now.slice(0, 10)}. To accept it, they run landing override ${repo.main} "reason" in their own terminal`
    pause(100)
  }
}

function attend(repo, strict) {
  const config = json(join(repo.dir, 'config.json'))
  let whole = !unset(repo.cwd).length
  try { verifyHooks(repo.cwd, config, repo.dir) } catch { whole = false }
  if (!whole) install(repo.cwd, repo.main)
  const moved = strict && drift(repo.cwd)
  if (moved) throw Error(moved)
}

export function install(cwd, main, env = process.env) {
  cwd = top(cwd)
  const invoke = (...args) => {
    const result = run(cwd, args, { env })
    if (result.status) throw Error(result.stderr.trim() || 'Cannot install landing gate')
    return result.stdout.trimEnd()
  }
  const common = invoke('rev-parse', '--path-format=absolute', '--git-common-dir')
  const tip = invoke('rev-parse', '--verify', 'refs/heads/' + main)
  const dir = join(common, 'pstack')
  const file = join(dir, 'config.json')
  const config = existsSync(file) ? json(file) : { main }
  if (config.main !== main) throw Error('Landing already protects ' + config.main)
  const original = join(common, 'hooks')
  const target = join(original, 'reference-transaction')
  const custom = configured(cwd, env)
  const managed = join(dir, 'hooks')
  // A moved project leaves the old absolute path to our own folder behind.
  if (custom && custom !== managed && !/[\\/]pstack[\\/]hooks$/.test(custom)) {
    const root = dirname(common), inner = relative(root, custom)
    config.hooksFromMain = isAbsolute(custom) && basename(common) === '.git' && !inner.startsWith('..') && !isAbsolute(inner)
    config.previousHooksPath = config.hooksFromMain ? inner.replaceAll('\\', '/') : custom
  }
  // The project went back to Git's default folder.
  if (!custom) { delete config.previousHooksPath; delete config.hooksFromMain }
  const previous = config.previousHooksPath
  const folder = previous ? managed : original
  for (const name of ['ready', 'verdicts']) mkdirSync(join(dir, name), { recursive: true })
  mkdirSync(folder, { recursive: true })
  refresh(join(dir, 'landing.mjs'), readFileSync(fileURLToPath(import.meta.url), 'utf8'))
  // The worktree audit script reads this one.
  refresh(join(dir, 'branch'), main)
  if (!existsSync(join(dir, 'main'))) writeFileSync(join(dir, 'main'), tip)
  // Everything inside the project is found from the hook's own place, so moving the project keeps it working.
  const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"
  const old = name => previous ? (config.hooksFromMain ? '"$self/../../.."/' : '') + quote(previous + '/' + name) : '"$self/' + name + '.user"'
  const head = '#!/bin/sh\nself=${0%/*}\ncase $self in /*|[A-Za-z]:*) ;; *) self=$PWD/$self ;; esac\n'
  // Project hooks expect a checkout. In a project folder that is not one, they run in main/.
  const call = name => 'old=' + old(name) + '\nif [ -f .git/pstack/config.json ] && [ -e main/.git ] && [ ! -f .git/index ]; then\n' +
    '  [ ! -x "$old" ] || case $old in /*|[A-Za-z]:*) ;; *) old=$PWD/$old ;; esac\n  cd main && unset GIT_DIR\nfi\n' + (previous && !isAbsolute(previous) && !config.hooksFromMain ?
    // From main/, a relative hooks folder outside the checkout starts from the project folder.
    '[ -x "$old" ] || [ ! -f ../.git/pstack/config.json ] || [ -f ../.git/index ] || old=../$old\n' : '') +
    '[ -x "$old" ] || exit 0\nexec "$old" "$@"\n'
  if (previous) {
    // Tracked hooks are in every checkout, and a project folder that is not one has them in main/.
    const root = dirname(common), places = config.hooksFromMain ? [root] : [cwd, ...basename(common) === '.git' ? [root, join(root, 'main')] : []]
    const extra = places.map(place => resolve(place, previous)).filter(from => existsSync(from) && statSync(from).isDirectory())
      .flatMap(from => readdirSync(from).filter(name => sameName.test(name) && statSync(join(from, name)).isFile()))
    const names = new Set([...clientHooks, ...extra])
    for (const name of readdirSync(folder)) if (sameName.test(name) && !names.has(name)) rmSync(join(folder, name))
    for (const name of names)
      refresh(join(folder, name), head + call(name), true)
  } else if (existsSync(target) && !readFileSync(target, 'utf8').includes('pstack landing gate')) {
    copyFileSync(target, target + '.user')
    chmodSync(target + '.user', 0o755)
  }
  // Git sends the transaction on stdin. Replay it to both hooks, including aborts. The project's hook does not see the private refs of landing.
  const both = previous || existsSync(target + '.user')
  const body = (both ? head + 'rows=$(cat) || exit 1\ntheirs=$rows\ncase $rows in *" refs/pstack/"*) theirs=$(printf "%s\\n" "$rows" | grep -v " refs/pstack/") ;; esac\n' +
    '[ "$theirs" != "$rows" ] && [ -z "$theirs" ] || printf "%s\\n" "$theirs" | (\n' + call('reference-transaction') + ') || {\n' +
    '  dir=$self/' + (previous ? '..' : '../pstack') + '\n  [ "$1" != prepared ] || [ ! -f "$dir/../' + renaming + '" ] || printf "%s\\n" "$rows" | node "$dir/landing.mjs" gate refused\n  exit 1\n}\n' +
    'exec <<EOF\n$rows\nEOF\n' : '') + hook(main, previous ? '..' : '../pstack')
  refresh(join(folder, 'reference-transaction'), body, true)
  if (!existsSync(file) || JSON.stringify(json(file)) !== JSON.stringify(config)) writeJson(file, config)
  for (const setting of unset(cwd, env)) invoke('config', '--local', '--replace-all', ...setting)
  // Branches of a fresh bare clone have no log yet. The hook tells a rename from a deletion by the log.
  const branches = () => lines(invoke('for-each-ref', '--format=%(refname)', 'refs/heads'))
  const made = branches().filter(ref => !existsSync(join(common, 'logs', ref))).filter(ref => {
    try { mkdirSync(dirname(join(common, 'logs', ref)), { recursive: true }); writeFileSync(join(common, 'logs', ref), '', { flag: 'wx' }); return true } catch (error) { if (!['EEXIST', 'ENOTDIR', 'ENOENT'].includes(error.code)) throw error }
  })
  // A branch deleted at this moment must not leave its log behind.
  if (made.length) { const left = new Set(branches()); for (const ref of made) if (!left.has(ref)) rmSync(join(common, 'logs', ref), { force: true }) }
  // Earlier versions noted branch moves here.
  for (const name of readdirSync(dir)) if (/^(?:moves(?:\.[\d.]+)?|left\.json|deleted)$/.test(name)) rmSync(join(dir, name), { force: true })
  if (previous && custom !== managed) invoke('config', '--local', 'core.hooksPath', managed)
  verifyHooks(cwd, config, dir, env)
  return dir
}

const key = (base, tree) => base + '-' + tree

function verdicts(repo, base, tree) {
  const dir = join(repo.dir, 'verdicts', key(base, tree))
  return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.json')).map(n => json(join(dir, n)))
    // An earlier version kept notes as findings that do not block.
    .map(v => v.verdict === 'PASS' && v.findings?.length ? { ...v, findings: [], notes: [...(v.notes ?? []), ...v.findings.map(({ where, problem }) => ({ where, problem }))] } : v) : []
}

// Returns why `next` may not become main, or nothing when it may.
export function refusal(repo, next) {
  const base = repo.last()
  if (base === next) return
  if (run(repo.cwd, ['merge-base', '--is-ancestor', base, next]).status)
    return 'it is not built on current ' + repo.main + '. Rebase the branch, then run ready and get a new verdict'
  const tree = git(repo.cwd, 'rev-parse', next + '^{tree}')
  if (!existsSync(join(repo.dir, 'ready', key(base, tree) + '.json')))
    return 'these exact files were never filed with ready against current ' + repo.main
  const found = verdicts(repo, base, tree)
  const workers = json(join(repo.dir, 'ready', key(base, tree) + '.json')).workers
  const failed = found.find(v => v.verdict === 'FAIL')
  if (failed) return 'reviewer ' + failed.reviewer + ' filed FAIL. Fix it, or have that reviewer file a new verdict'
  if (!found.some(v => v.verdict === 'PASS' && !workers.includes(v.reviewer))) return 'no reviewer has passed these exact files against current ' + repo.main
}

// Which branch Git is renaming, if it has already deleted the old name. The file id tells one log from another. A finished rename adds a line, so the size tells one rename from the next.
function renamed(repo) {
  const log = join(repo.common, renaming), note = join(repo.dir, 'renaming.json')
  let id, rows
  try { const { ino, size } = statSync(log, { bigint: true }); id = ino + '-' + size; rows = lines(readFileSync(log, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error; return { log } }
  const noted = existsSync(note) ? json(note) : {}
  return { log, note, id, rows, ...(noted.id === id && noted) }
}
function noteRename(repo, old, ref) {
  const { note, id, rows, ref: noted } = renamed(repo)
  // Another branch without a log may be deleted during a rename.
  if (id && !noted && (!rows.length || rows.some(row => move(row)[1] === old))) writeJson(note, { id, old, ref })
}
// Git stops in the middle of a rename when a hook refuses one of its steps. Puts the old name and its log back.
function undoRename(repo, deleting) {
  const { log, note, id, old, ref } = renamed(repo)
  if (!id) return ''
  const file = name => join(repo.common, 'logs', name), empty = name => !existsSync(file(name)) || !statSync(file(name)).size
  if (ref) {
    const lost = run(repo.cwd, ['rev-parse', '-q', '--verify', ref]).status
    if (lost ? run(repo.cwd, ['update-ref', ref, old]).status : !empty(ref)) return ''
    place(log, file(ref))
    // The next rename of this branch starts with the same log.
    rmSync(note, { force: true })
    return ' Kept ' + ref.slice(11) + '.'
  }
  const [own] = deleting.filter(empty)
  if (own) { mkdirSync(dirname(file(own)), { recursive: true }); place(log, file(own)) }
  return ''
}
function gate(repo, state, next, ref) {
  if (state === 'renaming') return noteRename(repo, next, ref)
  if (state === 'refused') return void undoRename(repo, lines(readFileSync(0, 'utf8')).map(row => row.split(' ')).filter(row => zero.test(row[1]) && row[2].startsWith('refs/heads/')).map(row => row[2]))
  if (zero.test(next)) {
    // Packing refs also deletes the loose file, but only after packed-refs holds the same commit and is unlocked.
    if (state === 'committed') return
    const packed = join(repo.common, 'packed-refs')
    const kept = !existsSync(packed + '.lock') && existsSync(packed) &&
      lines(readFileSync(packed, 'utf8')).includes(git(repo.cwd, 'rev-parse', repo.ref) + ' ' + repo.ref)
    if (kept) return
    // A forced rename deletes the renamed branch first, and Git does not put it back when a hook refuses the rest.
    const back = undoRename(repo, [repo.ref])
    throw Error('pstack gate refused to delete or replace ' + repo.main + '.' + back)
  }
  if (state === 'committed') return repo.remember(next)
  whole(repo)
  const why = refusal(repo, next)
  if (why) throw Error('pstack gate refused ' + repo.main + ': ' + why + '.\n' +
    'If a merge or reset already changed your files, undo only that with: git read-tree -m -u ' + next + ' HEAD')
}

const records = file => existsSync(file) ? [...new Set(lines(readFileSync(file, 'utf8')))].map(line => JSON.parse(line)) : []
const inside = (repo, old, tip) => !run(repo.cwd, ['merge-base', '--is-ancestor', old, tip]).status

// Every commit that main does not have yet, with its parents. One Git process, whatever the size of the history.
function unlanded(repo, commits) {
  const input = [...new Set(commits)].join('\n') + '\n^' + repo.ref + '\n'
  const listed = run(repo.cwd, ['rev-list', '--parents', '--ignore-missing', '--stdin'], { input })
  if (listed.status) throw Error(listed.stderr.trim())
  return new Map(lines(listed.stdout).map(line => { const [commit, ...parents] = line.split(' '); return [commit, parents] }))
}
function reach(graph, seen, tip) {
  for (const next = [tip]; next.length;) {
    const commit = next.pop()
    if (graph.has(commit) && !seen.has(commit)) { seen.add(commit); next.push(...graph.get(commit)) }
  }
}
// Follows commits, not branch names, so renames and replacement workers keep the history.
function trace(moves, graph, tips) {
  const seen = new Set(), mine = new Set()
  for (const tip of tips) reach(graph, seen, tip)
  for (let size = -1; size !== mine.size;) {
    size = mine.size
    for (const move of moves) if (!mine.has(move) && seen.has(move.next)) { mine.add(move); reach(graph, seen, move.old) }
  }
  return { seen, mine }
}

function alive(pid) { if (!(pid > 0)) return false; try { return process.kill(pid, 0) } catch (error) { return error.code === 'EPERM' } }
function locked(repo, work) {
  const lock = join(repo.dir, 'lock')
  for (let tries = 0; ; tries++) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); break } catch (error) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code) || tries > 1200) throw error
      let holder = 0
      try { holder = Number(readFileSync(lock, 'utf8')); if (!holder && Date.now() - statSync(lock).mtimeMs < 5000) holder = process.pid } catch { holder = process.pid }
      if (!alive(holder)) rmSync(lock, { force: true })
      else pause(50)
    }
  }
  try { return work() } finally { rmSync(lock, { force: true }) }
}

// Per branch: the last line of its Git log when it was last read, and in `left` the latest work that a reset took off it.
const positions = repo => existsSync(join(repo.dir, 'logs.json')) ? json(join(repo.dir, 'logs.json')) : {}

// Logs of deleted branches, saved by the hook. Renamed first, so the hook can add nothing to a file that is read here.
function savedLogs(repo) {
  for (const name of readdirSync(repo.dir)) if (/^gone\.\d+$/.test(name))
    try { renameSync(join(repo.dir, name), join(repo.dir, name + '.' + Date.now())) } catch (error) { if (!busy(error)) throw error }
  return readdirSync(repo.dir).filter(name => /^gone\.\d+\.\d+$/.test(name)).sort((a, b) => a.split('.')[2] - b.split('.')[2]).map(name => join(repo.dir, name))
    // Without its end, the hook is still writing and the branch still exists. After a minute, the hook was killed.
    .filter(file => readFileSync(file, 'utf8').endsWith('\n.\n') || Date.now() - statSync(file).mtimeMs > 60_000)
}
// A rename takes the log along, and deleting a branch deletes its log.
function branchLogs(repo, saved, known) {
  const logs = [], root = join(repo.common, 'logs')
  // Read before the logs, so a move that happens now is at worst read the next time.
  const tips = new Map(lines(git(repo.cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')).map(line => line.split(' ')))
  for (const line of saved.flatMap(file => lines(readFileSync(file, 'utf8'))))
    if (line.startsWith('= ')) { const [, ref, tip] = line.split(' '); logs.push({ ref, tip, rows: [] }) }
    else if (line !== '.') logs.at(-1)?.rows.push(line)
  const walk = ref => {
    for (const entry of readdirSync(join(root, ref), { withFileTypes: true })) try {
      const name = ref + '/' + entry.name
      if (entry.isDirectory()) { walk(name); continue }
      if (name === repo.ref) continue
      // A line without its end is still being written.
      const text = readFileSync(join(root, name), 'utf8')
      logs.push({ ref: name, rows: lines(text.slice(0, text.lastIndexOf('\n') + 1)), tip: tips.get(name), live: true })
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  if (!existsSync(join(root, 'refs/heads'))) return logs
  walk('refs/heads')
  // A branch that is being renamed has its log here for a moment, and then under the new name.
  // Until Git deleted the old name, its last line cannot be confirmed.
  const { rows, old = 'unknown' } = renamed(repo)
  if (rows) logs.push({ ref: renaming, rows, tip: old, live: true })
  else {
    const seen = new Set(logs.map(log => log.ref))
    if ([...tips.keys(), ...known].some(ref => ref !== repo.ref && !seen.has(ref))) walk('refs/heads')
  }
  return logs
}
// Where to go on reading a log, and the work that a reset took off this branch before that line.
function resume(known, { ref, rows }) {
  const from = rows.map(row => /\tBranch: renamed (\S+) to /.exec(row)?.[1]).findLast(Boolean)
  const own = known[ref] ?? known[from], same = [own, ...Object.values(known)].find(state => state && rows.includes(state.last))
  if (same) return [rows.indexOf(same.last) + 1, same.left]
  // Someone shortened the log. But one that starts with a creation belongs to a new branch with an old name.
  return [0, own && !/^0+ /.test(rows[0]) ? own.left : undefined]
}

const move = row => /^([0-9a-f]{40,}) ([0-9a-f]{40,}) /.exec(row)?.slice(1) ?? []

// Says whether a log line made its commit. Otherwise the branch only went to a commit from elsewhere.
function made(row) {
  const said = row.slice(row.indexOf('\t') + 1), [, next] = move(row)
  // A rebase that replays nothing ends on the commit it started from. Branch names and commit titles can hold any of these words.
  const onto = /^(?:rebase|pull)\b.*(?:\(finish\)|finished): \S+ onto ([0-9a-f]+)$/.exec(said)?.[1]
  if (onto) return onto !== next
  return /^(?:commit|cherry-pick|revert|am|merge|pull|rebase)\b/.test(said) && !/^(?:merge|pull)\b.*: Fast-forward$|^cherry-pick: fast-forward$/.test(said)
}

// The refs under refs/pstack/ only keep commits from being cleaned up. They are no work of the project, so its hooks have no say in them.
const noHooks = ['-c', 'core.hooksPath=/dev/null']
// Turns the logs into history. Keeps rewrites and moves onto newer main, and drops ordinary commits.
const settle = repo => locked(repo, () => sort(repo))
function sort(repo) {
  const known = positions(repo), saved = savedLogs(repo), logs = branchLogs(repo, saved, Object.keys(known))
  const live = new Set(logs.filter(log => log.live).map(log => log.ref))
  if (!saved.length && Object.keys(known).every(ref => live.has(ref)) && logs.every(({ ref, rows }) => known[ref] && (!rows.length || rows.at(-1) === known[ref].last))) return
  // Git logs a move just before it makes it, and may still fail then. The next line, or the branch itself, shows if it did.
  const happened = ({ rows, tip }, i) => { const then = i + 1 < rows.length ? move(rows[i + 1])[0] : tip; return !then || zero.test(then) || then === move(rows[i])[1] }
  const graph = unlanded(repo, [...logs.flatMap(log => log.rows.flatMap(row => move(row).filter(commit => !zero.test(commit)))), ...Object.values(known).map(state => state.left).filter(Boolean)])
  const kept = [], past = new Set(records(join(repo.dir, 'history')).map(m => m.old + m.next))
  const files = commit => lines(git(repo.cwd, 'diff', '--name-only', '--no-renames', repo.ref + '...' + commit))
  // A publishing branch such as gh-pages shares no commit with main, so it holds no work for main.
  const apart = commit => run(repo.cwd, ['merge-base', commit, repo.ref]).status
  for (const log of logs) {
    const { rows } = log
    // A last line that did not happen yet is read again the next time.
    const end = rows.length && !happened(log, rows.length - 1) ? rows.length - 1 : rows.length
    let [i, left] = resume(known, log)
    for (; i < end; i++) {
      const [from, next] = move(rows[i])
      if (!next || zero.test(from) || zero.test(next) || !happened(log, i)) continue
      // A reset to main leaves the branch's work behind. The next commit that the branch makes is that work again, squashed or picked.
      if (!graph.has(next)) { if (graph.has(from) && (!graph.has(left) || past.has(left + from))) left = from; continue }
      const old = graph.has(left) ? left : from
      if (!graph.has(old)) continue
      left = undefined
      if (old === next) continue
      const before = graph.get(old).join(' '), after = graph.get(next).join(' ')
      if (after === old) continue
      let onto = null
      if (before !== after) {
        const base = run(repo.cwd, ['merge-base', next, repo.ref]).stdout.trim()
        if (base && !inside(repo, base, old)) onto = base
        const reached = new Set()
        reach(graph, reached, next)
        if (!onto && reached.has(old)) continue
      }
      if (apart(old) || apart(next)) continue
      // This commit came from elsewhere. It may be a base for the work, so the work still waits. Only a commit to the same files can also replace it.
      if (!rows.some(row => move(row)[1] === next && made(row))) {
        left = old
        const theirs = new Set(files(next))
        if (!files(old).some(file => theirs.has(file))) continue
      }
      if (past.has(old + next)) continue
      past.add(old + next)
      kept.push({ old, next, onto, at: new Date().toISOString() })
    }
    const seen = known[log.ref]
    known[log.ref] = { last: rows.length ? rows[end - 1] : seen?.last, left }
  }
  for (const ref of Object.keys(known)) if (!live.has(ref)) delete known[ref]
  // Work that still waits is safe in the log of its own branch, which Git keeps.
  const hold = new Set(kept.map(m => m.old))
  if (hold.size) {
    const named = run(repo.cwd, [...noHooks, 'update-ref', '--stdin'], { input: [...hold].map(c => `update refs/pstack/pre/${c} ${c}\n`).join('') })
    if (named.status) throw Error(named.stderr.trim())
    appendFileSync(join(repo.dir, 'history'), kept.map(m => JSON.stringify(m) + '\n').join(''))
  }
  writeJson(join(repo.dir, 'logs.json'), known)
  for (const file of saved) rmSync(file, { force: true })
}
const waiting = (known, graph) => Object.values(known).map(state => state.left).filter(commit => graph.has(commit))

// Drops history that no unlanded branch needs. Reads the branches before sorting their moves, and keeps a day's worth,
// so a branch that is rewritten at this moment loses nothing.
export function prune(repo, tips = lines(git(repo.cwd, 'for-each-ref', '--format=%(objectname)', 'refs/heads'))) {
  locked(repo, () => {
    const earlier = positions(repo)
    sort(repo)
    const known = positions(repo), held = waiting(known, unlanded(repo, Object.values(known).map(state => state.left).filter(Boolean)))
    const files = ['history', 'decisions'].map(name => join(repo.dir, name))
    const [moves, notes] = files.map(records)
    const fresh = row => Date.now() - Date.parse(row.at) < 24 * 3600_000
    // Later moves start where the logs stood when they were read, which may be newer than the names. A log on its way to a new name shows only in the earlier reading.
    const ends = [...tips, ...held, ...[...Object.values(earlier), ...Object.values(known)].flatMap(state => [state.left, move(state.last)[1]]).filter(commit => commit && !zero.test(commit))]
    const { seen, mine } = trace(moves, unlanded(repo, [...ends, ...moves.flatMap(m => [m.old, m.next]), ...notes.map(n => n.head)]), ends)
    const rows = [moves.filter(m => mine.has(m) || fresh(m)), notes.filter(n => seen.has(n.head) || fresh(n))]
    for (const [i, file] of files.entries()) if (existsSync(file)) {
      writeFileSync(file + '.new', rows[i].map(row => JSON.stringify(row) + '\n').join(''))
      place(file + '.new', file)
    }
    const keep = new Set([...rows[0].map(m => m.old), ...held])
    const gone = lines(git(repo.cwd, 'for-each-ref', '--format=%(refname)', 'refs/pstack/pre')).filter(ref => !keep.has(ref.split('/').pop()))
    if (gone.length) run(repo.cwd, [...noHooks, 'update-ref', '--stdin'], { input: gone.map(ref => 'delete ' + ref + '\n').join('') })
  })
}

const contractsIn = message => [...message.matchAll(/^Contract:[ \t]*(.+(?:\n[ \t]+.+)*)/gmi)].map(m => m[1].replace(/\s+/g, ' ').trim())
function log(cwd, range) {
  return git(cwd, 'log', '--reverse', '--format=%H%x00%s%x00%B%x01', range).split('\x01').map(s => s.trim()).filter(Boolean)
    .map(entry => { const [commit, subject, body] = entry.split('\0'); return { commit, subject, contracts: contractsIn(body) } })
}

// A line that defines a function, method or class, in the common brace and indent languages.
const keyword = /^(?:if|for|while|switch|catch|return|await|throw|new|else|do|super|with|elif|match|assert|print|expect|require|typeof|yield)$/
function defined(line) {
  const text = line.trim()
  const named = /^(?:(?:export|default|async|pub(?:\([^)]*\))?|public|private|protected|internal|static|abstract|final|declare|unsafe)\s+)*(?:function\s*\*?|class|interface|def|fn|func|struct|trait|enum|type)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/.exec(text)
  if (named) return named[1]
  const valued = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/.exec(text)
  if (valued) return valued[1]
  const method = /^(?:(?:public|private|protected|internal|static|async|override|abstract|final|virtual|get|set)\s+)*#?([A-Za-z_$][\w$]*)\??\s*(?:<[^>()]*>)?\(([^'"`]*)$/.exec(text)
  if (method && !keyword.test(method[1]) && !method[2].includes('=>') && (/\{$/.test(text) || /\)\s*:\s*[^=]+;$/.test(text) || /\($/.test(text))) return method[1]
}
const prose = /\.(?:md|mdx|txt|rst|adoc|lock)$|(?:^|\/)(?:package-lock\.json|CHANGELOG[^/]*)$/i

// Compares two sides that both left `base`. Read-only: merged objects go to a temporary store.
export function conflicts(cwd, main, branch) {
  const store = mkdtempSync(join(tmpdir(), 'landing-'))
  const env = { ...process.env, GIT_OBJECT_DIRECTORY: store,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'objects') }
  delete env.GIT_QUARANTINE_PATH
  try {
    const base = git(cwd, 'merge-base', main, branch)
    const merge = run(cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', main, branch], { env })
    if (merge.status > 1) throw Error(merge.stderr)
    const [tree, ...text] = lines(merge.stdout)
    const names = (side, ...more) => lines(git(cwd, 'diff', '--name-only', '--no-renames', ...more, base, side))
    const history = (...args) => lines(git(cwd, 'log', '--format=%h %s', base + '..' + main, ...args))
    // Lines each side added and removed, without prose files.
    const edits = side => {
      const found = { '+': [], '-': [] }
      let file = ''
      for (const l of git(cwd, 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base, side).split('\n')) {
        if (/^(?:---|\+\+\+) (?:[ab]\/|\/dev\/null)/.test(l)) { if (!l.endsWith('/dev/null')) file = l.slice(6); continue }
        if ((l[0] === '+' || l[0] === '-') && !prose.test(file)) found[l[0]].push({ file, body: l.slice(1) })
      }
      const words = sign => new Set(found[sign].flatMap(l => l.body.match(/[A-Za-z_]\w{3,}/g) ?? []))
      const defs = sign => new Set(found[sign].map(l => defined(l.body)).filter(name => name?.length > 2))
      const placed = new Set(found['+'].map(l => l.file + '\0' + defined(l.body)))
      return { added: words('+'), removed: words('-'), addedDefs: defs('+'), removedDefs: defs('-'), placed }
    }
    const code = treeish => run(cwd, ['grep', '-InE', '[A-Za-z_]', treeish], { env }).stdout.split('\n')
      .map(l => /^[^:]+:([^:]+):(\d+):(.*)$/s.exec(l)).filter(m => m && !prose.test(m[1])).map(([, path, line, body]) => ({ path, line, body }))
    const cache = new Map()
    const index = treeish => cache.get(treeish) ?? cache.set(treeish, (() => {
      const words = new Set(), defs = new Set()
      for (const { body } of code(treeish)) {
        for (const w of body.match(/[A-Za-z_]\w{3,}/g) ?? []) words.add(w)
        const name = defined(body)
        if (name) defs.add(name)
      }
      return { words, defs }
    })()).get(treeish)
    const merged = code(tree)
    const at = rows => rows.slice(0, 6).map(r => `${r.path}:${r.line}: ${r.body.trim().slice(0, 120)}`)

    const items = text.map(path => ({ id: 'text:' + path, ask: 'Both sides changed the same lines. Which intent did you keep from each side?', main: history('--', path) }))
    const mine = new Set(names(branch))
    for (const path of names(main)) if (mine.has(path) && !text.includes(path))
      items.push({ id: 'both:' + path, ask: 'Git merged this file by itself. Do the two changes still work together?', main: history('--', path) })
    const M = edits(main), B = edits(branch)
    for (const [side, mineEdits, theirs, who] of [[main, M, B, 'main'], [branch, B, M, 'this branch']]) {
      const gone = new Map()
      const uses = (w, more) => merged.filter(r => new RegExp(more.replace('NAME', w.replace(/[$]/g, '\\$&'))).test(r.body) && defined(r.body) !== w)
      for (const w of mineEdits.removedDefs) if (!index(side).defs.has(w)) {
        const found = uses(w, '(?:\\.|\\b)NAME\\s*\\(|\\bNAME\\b\\s*[,}].*\\bfrom\\b|\\bextends\\s+NAME\\b')
        if (found.length && (theirs.added.has(w) || found.some(r => !text.includes(r.path)))) gone.set(w, found)
      }
      for (const w of mineEdits.removed) if (!gone.has(w) && !index(side).words.has(w)) {
        const found = uses(w, '\\bNAME\\b').filter(r => !text.includes(r.path))
        if (found.length) gone.set(w, found)
      }
      const files = new Set(lines(git(cwd, 'ls-tree', '-r', '--name-only', side)).map(f => f.split('/').pop()))
      for (const path of names(side, '--diff-filter=D')) {
        const name = path.split('/').pop()
        const found = files.has(name) ? [] : merged.filter(r => r.body.includes(name))
        if (found.length) gone.set(name, found)
      }
      for (const [w, found] of gone) items.push({ id: 'gone:' + w, ask: `Removed by ${who} but still used after merging. Move each use to the replacement.`, at: at(found), ...(who === 'main' && { main: history('-S' + w) }) })
    }
    for (const place of B.placed) {
      const [path, name] = place.split('\0')
      const found = M.placed.has(place) ? merged.filter(r => r.path === path && defined(r.body) === name) : []
      if (found.length > 1) items.push({ id: 'new:' + name, ask: 'Both sides wrote a definition with this name in one file. Keep one, and move every use to it.', at: at(found) })
    }
    for (const { commit, subject, contracts } of log(cwd, base + '..' + main))
      for (const [i, contract] of contracts.entries()) if (!/^none\b/i.test(contract)) {
        const about = [...contract.matchAll(/`([^`]+)`/g)].flatMap(m => m[1].match(/[A-Za-z_]\w{2,}/g) ?? [])
        items.push({ id: 'meaning:' + commit.slice(0, 8) + (i ? '.' + i : ''), ask: contract, main: [commit.slice(0, 8) + ' ' + subject], youAlsoUse: [...new Set(about)].filter(w => B.added.has(w)) })
      }
    return items
  } finally {
    rmSync(store, { recursive: true, force: true })
  }
}

function position(repo) {
  const branch = run(repo.cwd, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim()
  const main = git(repo.cwd, 'rev-parse', repo.ref), head = git(repo.cwd, 'rev-parse', 'HEAD')
  return { branch, main, head, tree: git(repo.cwd, 'rev-parse', 'HEAD^{tree}'),
    upToDate: !run(repo.cwd, ['merge-base', '--is-ancestor', main, head]).status }
}

function gather(repo, head) {
  settle(repo)
  const main = git(repo.cwd, 'rev-parse', repo.ref)
  const moves = records(join(repo.dir, 'history')), notes = records(join(repo.dir, 'decisions'))
  const { seen, mine } = trace(moves, unlanded(repo, [head, ...moves.flatMap(m => [m.old, m.next]), ...notes.map(n => n.head)]), [head])
  const pairs = moves.filter(m => mine.has(m) && m.onto)
  const decisions = notes.filter(n => seen.has(n.head)).filter((n, i, all) => all.findIndex(o => o.decision === n.decision) === i)
  if (!inside(repo, main, head)) pairs.push({ old: head, onto: main })
  const found = new Map()
  for (const { old, onto } of pairs) for (const item of conflicts(repo.cwd, onto, old)) found.set(item.id, item)
  // The exact commands, because a worker that guesses the starting commit reads an empty log.
  const from = pairs.length && git(repo.cwd, 'merge-base', '--octopus', main, ...pairs.map(p => p.old))
  const files = [...new Set([...found.keys()].map(id => /^(?:text|both):(.+)$/.exec(id)?.[1]).filter(Boolean))]
  // Single quotes mean the same in Bash and PowerShell. Without paths the log is longer but complete.
  const named = files.length && files.length <= 20 && !files.some(f => f.includes("'"))
  const read = found.size ? [`git log -p --reverse ${from}..${main}${named ? ' -- ' + files.map(f => `':(top)${f}'`).join(' ') : ''}`,
    `git log -p --reverse ${from}..${pairs.at(-1).old}`] : []
  return { items: [...found.values()], read, before: pairs.map(p => p.old), decisions }
}

const who = named => named ?? process.env.T3CODE_THREAD_ID
function answered(items, answers) {
  if (!answers || typeof answers !== 'object') throw Error('Add answers, one per item: {"answers": {"<id>": "what you did"}}')
  const missing = items.filter(item => !says(answers[item.id])).map(item => item.id)
  if (missing.length) throw Error('Answer every item. Missing: ' + missing.join(', '))
}

function check(repo) {
  const at = position(repo)
  if (!at.branch) throw Error(existsSync(git(repo.cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'rebase-merge'))
    ? 'A rebase is still open. Fix the conflict markers yourself, git add the files, then run git rebase --continue. Run git rebase --abort only to report intents that cannot both hold'
    : 'Check out the branch first')
  const { items, read, decisions } = gather(repo, at.head)
  return { branch: at.branch, mainBranch: repo.main, main: at.main, upToDate: at.upToDate, items, read, decisions,
    next: at.upToDate ? 'Answer every item, then run ready.' : 'Run the read commands to see what main and your branch each did. Then run git rebase ' + repo.main + ' and fix the conflict markers yourself.' }
}

function ready(repo, file) {
  const at = position(repo)
  if (!at.branch || at.branch === repo.main) throw Error('Run ready from the branch you want to land')
  if (!at.upToDate) throw Error('Main moved. Run check, then git rebase ' + repo.main)
  if (git(repo.cwd, 'status', '--porcelain', '--untracked-files=no')) throw Error('Commit your changes first')
  const changed = new Set(lines(git(repo.cwd, 'diff', '--name-only', '--no-renames', '--diff-filter=d', at.main, 'HEAD')))
  const marked = lines(run(repo.cwd, ['grep', '-IlE', '^(<{7}|>{7}) ']).stdout).filter(f => changed.has(f)).slice(0, 10).join(', ')
  if (marked) throw Error('Conflict markers remain in ' + marked)
  const commits = log(repo.cwd, at.main + '..HEAD')
  const contracts = commits.flatMap(c => c.contracts)
  if (!commits.length) throw Error('Nothing to land')
  if (!contracts.length) throw Error('Add a Contract: line to a commit message. Say what existing callers must now do differently, naming symbols in backticks, or write Contract: none')
  // Backticks run as commands in Bash and vanish in PowerShell, so a message typed on the command line arrives damaged.
  const damaged = contracts.find(c => !/^none\b/i.test(c) && !/`[^`]+`/.test(c))
  if (damaged) throw Error('This Contract: line names nothing in backticks, or the shell removed them: ' + damaged +
    '\nWrite the whole message to a file, then run git commit --amend -F FILE. For an older commit, squash: git reset --soft $(git merge-base ' + repo.main + ' HEAD), then commit again')
  const { answers, tests } = json(file)
  const { items, before, decisions } = gather(repo, at.head)
  answered(items, answers)
  if (!Array.isArray(tests) || !tests.length || !tests.every(t => says(t, 3))) throw Error('Add tests, the commands that check the whole project: {"tests": ["npm test"]}')
  const results = tests.map(command => {
    const started = Date.now()
    const r = spawnSync(command, { cwd: repo.cwd, shell: true, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true })
    const result = { command, exit: r.status, seconds: Math.round((Date.now() - started) / 1000), end: (r.stdout + r.stderr).slice(-1500) }
    if (r.status) throw Error(`${command} failed with exit ${r.status}\n${result.end}`)
    return result
  })
  const now = position(repo)
  if (now.head !== at.head || now.main !== at.main || git(repo.cwd, 'status', '--porcelain', '--untracked-files=no')) throw Error('Files or main changed during the tests. Run ready again')
  const target = join(repo.dir, 'ready', key(at.main, at.tree) + '.json')
  const worker = who() ?? 'unknown'
  writeJson(target, {
    branch: at.branch, base: at.main, head: at.head, tree: at.tree, before, contracts, items, answers, decisions, tests: results,
    worker, workers: [...new Set([...(existsSync(target) ? json(target).workers : []), worker])], at: new Date().toISOString() })
  return { ready: at.branch, head: at.head, next: 'Hand the branch name to an independent reviewer.' }
}

function filed(repo, commit) {
  const base = git(repo.cwd, 'rev-parse', repo.ref), tree = git(repo.cwd, 'rev-parse', commit + '^{tree}')
  const file = join(repo.dir, 'ready', key(base, tree) + '.json')
  if (!existsSync(file)) throw Error('No ready record for these files against current ' + repo.main + '. The worker must run ready first')
  return json(file)
}

function show(repo, branch) {
  git(repo.cwd, 'rev-parse', '--verify', 'refs/heads/' + branch)
  let record, stale
  try { record = filed(repo, 'refs/heads/' + branch) } catch (error) {
    // The next worker still needs the findings after main or the branch moved.
    const dir = join(repo.dir, 'ready')
    record = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => json(join(dir, n)))
      .filter(r => r.branch === branch).sort((a, b) => b.at.localeCompare(a.at))[0]
    if (!record) throw error
    stale = 'This is an older record. The branch or ' + repo.main + ' moved, so it needs ready and a new verdict'
  }
  return { ...(stale && { stale }), ...record, incoming: record.before.length ? 'git log ' + git(repo.cwd, 'merge-base', record.before[0], record.base) + '..' + record.base : null,
    compare: record.before.map(old => `git range-diff ${git(repo.cwd, 'merge-base', old, record.base)}..${old} ${record.base}..${record.head}`),
    verdicts: verdicts(repo, record.base, record.tree) }
}

function verdict(repo, file, name) {
  const record = filed(repo, 'HEAD')
  const reviewer = who(name)
  if (!reviewer) throw Error('Name the reviewer with --as NAME')
  if (record.workers.includes(reviewer)) throw Error('A worker that filed ready cannot review it')
  if (git(repo.cwd, 'status', '--porcelain', '--untracked-files=no')) throw Error('Your checkout differs from the reviewed commit')
  const input = json(file)
  const { verdict: result, checks, findings = [], notes = [], answers } = input
  if (!['PASS', 'FAIL'].includes(result)) throw Error('verdict must be PASS or FAIL. Both can carry notes')
  if (!Array.isArray(checks) || !checks.length || !checks.every(c => says(c.did) && says(c.saw, 2))) throw Error('Add checks you ran yourself: [{"did": "...", "saw": "..."}]')
  if (![findings, notes].every(list => Array.isArray(list) && list.every(f => says(f?.where, 2) && says(f.problem)))) throw Error('Each finding and note needs where and problem')
  if (findings.some(f => f.blocking === false)) throw Error('Move findings that do not block the landing to notes')
  if (findings.length > 0 !== (result === 'FAIL')) throw Error('FAIL needs findings, and PASS cannot have any. Findings must be fixed before landing. Put the rest in notes')
  if (result !== 'FAIL') answered(record.items, answers)
  const dir = join(repo.dir, 'verdicts', key(record.base, record.tree))
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, createHash('sha256').update(reviewer).digest('hex').slice(0, 32) + '.json'), { verdict: result, reviewer, base: record.base, head: record.head, tree: record.tree, checks, findings, notes, answers, at: new Date().toISOString() })
  return { verdict: result, branch: record.branch, head: record.head }
}

function decide(repo, branch, text) {
  const head = git(repo.cwd, 'rev-parse', '--verify', 'refs/heads/' + branch)
  if (!says(text)) throw Error('Write the decision')
  if (inside(repo, head, repo.ref)) throw Error(branch + ' has no work of its own yet. Put the answer in the brief')
  const row = JSON.stringify({ branch, head, main: git(repo.cwd, 'rev-parse', repo.ref), decision: text, at: new Date().toISOString() }) + '\n'
  locked(repo, () => appendFileSync(join(repo.dir, 'decisions'), row))
  return { decided: branch }
}

const journal = repo => join(repo.dir, 'layout.json'), over = repo => join(repo.dir, 'layout.done')
const half = repo => existsSync(journal(repo)) && !existsSync(over(repo))
// Another program may hold the journal open. The second file then says that nothing is half moved.
function close(repo) {
  try { rmSync(journal(repo), { force: true }) } catch (error) { if (!busy(error)) throw error; return writeFileSync(over(repo), '') }
  rmSync(over(repo), { force: true })
}
function whole(repo) {
  if (half(repo)) throw Error('The project folder is only half rearranged. Run landing layout again to finish it')
}
function holder(repo) {
  whole(repo)
  return git(repo.cwd, 'worktree', 'list', '--porcelain').split('\n\n').find(w => w.split('\n').includes('branch ' + repo.ref))
    ?.split('\n')[0].slice('worktree '.length)
}

// In a project folder that is not a checkout, local main lives in its own locked folder, so cleaning up worktrees never takes it.
// Puts the folder back when someone deleted it by hand.
export function mainFolder(repo) {
  const project = dirname(repo.common), path = join(project, 'main')
  if (basename(repo.common) !== '.git' || git(project, 'rev-parse', '--is-bare-repository') !== 'true') return ''
  return locked(repo, () => {
    let at = holder(repo)
    // Our own lock would keep a deleted checkout of main listed forever. A drive that is not connected may come back.
    if (at && resolve(at) !== path && !existsSync(at) && existsSync(parse(at).root) &&
      git(project, 'worktree', 'list', '--porcelain').split('\n\n').some(w => w.startsWith('worktree ' + at + '\n') && w.includes('\nlocked ' + keepMain[2])))
      if (!run(project, ['worktree', 'remove', '--force', '--force', at]).status) at = undefined
    if (at && (existsSync(join(at, '.git')) || resolve(at) !== path)) {
      // Someone made this folder by hand. Git refuses to lock it twice.
      if (existsSync(join(at, '.git'))) run(project, ['worktree', 'lock', ...keepMain.slice(1), at])
      return ''
    }
    if (existsSync(path) && readdirSync(path).length) return `${path} is not empty, so local ${repo.main} has no folder of its own`
    // Main stays where it is, so project hooks have no say in this.
    git(project, ...noHooks, 'worktree', 'add', '--quiet', ...(at ? ['--force', '--force'] : []), ...keepMain, path, repo.main)
    // The project's own hooks may have come with it.
    install(project, repo.main)
    return ''
  })
}
const keepMain = ['--lock', '--reason', 'Local main lives here and landing updates it. Never remove this folder']

// Turns a project folder that is a checkout into one that only holds main/, worktrees/ and .audit/. Moves every file and deletes none.
// A step that fails puts everything back. The journal lets a second run finish after a crash, and stops landings until then.
const stay = ['.git', 'main', 'worktrees', '.audit']
// An address on a server, or a shorthand such as team:lib.git.
const address = text => /^(?!file:|ext:)[\w.@+-]{2,}:(?!:)\S*$/i.test(text)
// Git settings that may break when the files move to main/. Only what is clearly harmless passes, so a form nobody thought of stops layout and breaks nothing.
function strays(project, file) {
  if (!existsSync(file)) return []
  const real = realpathSync.native, away = (from, to) => { const way = relative(from, to); return way === '..' || way.startsWith('..' + sep) || isAbsolute(way) }
  // One full path to something that exists and is no part of the project, also when a link leads there.
  const outside = text => {
    const path = text.replace(/^~(?=[\\/])/, () => homedir())
    if (!(process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : isAbsolute(path)) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) || !existsSync(path)) return false
    return [project, real(project)].every(from => away(from, resolve(path)) && away(from, real(path)))
  }
  // One word. Anything longer may be a command that names a file.
  const plain = text => /^[\w.,@+%-]*$/.test(text)
  const shared = resolve(file) === resolve(project, '.git', 'config'), own = resolve(file) === resolve(project, '.git', 'config.worktree')
  const remotes = ['.', ...lines(git(project, 'remote'))]
  const cells = git(project, 'config', '--file', file, '--includes', '--show-origin', '--list', '-z').split('\0'), found = []
  for (let i = 0; i + 1 < cells.length; i += 2) {
    const [name, ...more] = cells[i + 1].split('\n'), value = more.join('\n'), title = name.slice(name.indexOf('.') + 1, Math.max(name.indexOf('.') + 1, name.lastIndexOf('.')))
    const lead = address(value) || outside(value)
    const harmless = () => {
      if (/^includeif\./.test(name) || !/^(?:branch|remote|gc)\./.test(name) && !address(title) && (/^url\./.test(name) || !plain(title))) return false
      // Landing set the first one itself. The others hold no path.
      if (shared && name === 'core.hookspath' || /^user\.(?:name|email)$|^remote\..*\.(?:fetch|push)$/.test(name)) return true
      if (/^branch\..*\.(?:push)?remote$|^remote\.pushdefault$/.test(name)) return lead || remotes.includes(value)
      if (/^branch\./.test(name)) return true
      // These would start from another folder.
      if (/^remote\..*\.(?:push)?url$/.test(name) || own && name === 'include.path') return lead
      // A file name would be looked up in the project folder too.
      return lead || plain(value) && (!value || !existsSync(join(project, value)))
    }
    if (!harmless()) found.push(name + ' = ' + value + ' (' + cells[i].replace(/^file:/, '') + ')')
  }
  return found
}
function layout(repo) {
  const project = dirname(repo.common), path = join(project, 'main')
  const at = (...names) => names.filter(name => existsSync(join(repo.common, name)))
  // These steps are no work of the project, so its hooks have no say in them.
  const quiet = (...args) => git(project, ...noHooks, ...args)
  const setting = name => run(project, ['config', '--type=bool', name]).stdout.trim() === 'true'
  // With settings per worktree, a shared core.bare would also reach the other checkouts.
  const bare = (...value) => run(project, ['config', '--file', join(repo.common, setting('extensions.worktreeConfig') ? 'config.worktree' : 'config'), 'core.bare', ...value])
  const status = cwd => git(cwd, 'status', '--porcelain', '-z', '--untracked-files=all', '--', '.', ':(exclude)worktrees', ':(exclude).audit')
  const files = () => readdirSync(project).filter(name => !stay.includes(name))
  const single = (to, names) => {
    const twice = names.filter(name => existsSync(join(to, name)))
    if (twice.length) throw Error(`These exist in both ${project} and ${path}: ${twice.join(', ')}. Move one of each away, then run layout again`)
  }
  const move = (from, to, names) => { for (const name of names) { single(to, [name]); place(join(from, name), join(to, name)) } }
  // Read from the pointer file, because Git cannot answer for a worktree it only half made.
  const admin = () => {
    const text = readFileSync(join(path, '.git'), 'utf8').trim(), all = join(resolve(repo.common), 'worktrees')
    // A killed Git may leave the pointer empty. The other half of the link then still names the folder.
    if (!text) return existsSync(all) ? readdirSync(all).map(name => join(all, name)).find(dir => existsSync(join(dir, 'gitdir')) && resolve(dir, readFileSync(join(dir, 'gitdir'), 'utf8').trim()) === join(path, '.git')) : undefined
    const found = /^gitdir: (.+)$/m.exec(text)?.[1]
    // Git may write a relative path here.
    if (!found || resolve(path, found, '..') !== all) throw Error(path + ' belongs to another repository')
    return resolve(path, found)
  }
  const detach = () => { const found = admin(); rmSync(join(path, '.git')); if (found) rmSync(found, { recursive: true, force: true }) }
  // A split index keeps most of its content in separate files.
  const indexes = dir => readdirSync(dir).filter(name => name === 'index' || /^sharedindex\.[0-9a-f]+$/.test(name))
  const copyIndex = (from, to) => { for (const name of indexes(from).reverse()) copyFileSync(join(from, name), join(to, name)) }
  // The project hooks that a commit in this checkout runs, by name and content.
  const projectHooks = dir => {
    const { previousHooksPath: was, hooksFromMain } = json(join(repo.dir, 'config.json'))
    if (!was) return { hooks: {} }
    const folder = resolve(hooksFromMain ? project : dir, was)
    try { return { hooks: Object.fromEntries(readdirSync(folder).filter(name => statSync(join(folder, name)).isFile()).sort().map(name => [name, createHash('sha1').update(readFileSync(join(folder, name))).digest('hex')])), full: realpathSync.native(folder) } } catch { return { hooks: {} } }
  }
  const plan = () => {
    if (basename(repo.common) !== '.git') throw Error('Expected the repository in the .git folder of the project')
    if (git(project, 'branch', '--show-current') !== repo.main) throw Error('Check out ' + repo.main + ' in the project folder first')
    const open = at('rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'index.lock')
    if (open.length) throw Error('Finish the open Git operation in the project folder first: ' + open.join(', '))
    if (run(project, ['config', '--get', 'core.worktree']).stdout.trim()) throw Error('A project with core.worktree set keeps its layout')
    if (at('modules').length || setting('core.sparseCheckout')) throw Error('A project with submodules or a sparse checkout keeps its layout')
    if (existsSync(path)) throw Error(path + ' already exists')
    if (git(project, 'ls-files', '--', 'worktrees', '.audit')) throw Error('The project has its own files in worktrees/ or .audit/')
    const inner = lines(git(project, 'worktree', 'list', '--porcelain')).filter(l => l.startsWith('worktree ')).map(l => relative(project, l.slice(9)))
      .filter(p => p && !isAbsolute(p) && !['..', ...stay].includes(p.split(sep)[0]))
    if (inner.length) throw Error('Move or remove these worktrees first: ' + inner.join(', '))
    const found = configs().flatMap(file => strays(project, file))
    if (found.length) throw Error('Nothing changed. The files of the project move to main/, and these Git settings may stop working. Write them down, remove them and run layout again. Then set them again, with full paths to where the files are now:\n' + found.join('\n'))
    // The project folder itself, the next worker, and every checkout there is.
    const checkouts = [project, join(project, 'worktrees', 'next'), ...lines(git(project, 'worktree', 'list', '--porcelain')).filter(l => l.startsWith('worktree ')).map(l => resolve(l.slice(9))).filter(dir => dir !== resolve(project))]
    writeJson(journal(repo), { before: status(project), found: checkouts.map(dir => ({ dir, ...projectHooks(dir) })), hooks: json(join(repo.dir, 'config.json')).previousHooksPath })
  }
  // Git ignores these files in a bare project, so one that another program holds open can wait for the next run.
  const tidy = () => { for (const name of indexes(repo.common)) try { rmSync(join(repo.common, name), { force: true }) } catch (error) { if (!busy(error)) throw error } }
  // The next clone, and Git commands in the project folder, start from HEAD.
  const head = () => { if (git(project, 'symbolic-ref', 'HEAD') !== repo.ref) quiet('symbolic-ref', 'HEAD', repo.ref) }
  const hooks = path => { const file = join(repo.dir, 'config.json'), config = json(file), next = path(json(journal(repo)).hooks, config); if (next && next !== config.previousHooksPath) writeJson(file, { ...config, previousHooksPath: next }); install(project, repo.main) }
  const admins = join(repo.common, 'worktrees')
  const configs = () => [join(repo.common, 'config'), join(repo.common, 'config.worktree'), ...(existsSync(admins) ? readdirSync(admins).map(name => join(admins, name, 'config.worktree')).filter(existsSync) : [])]
  // What belongs to the checkout itself: its own settings, and the log of where it was.
  const copyOwn = to => {
    for (const name of ['logs/HEAD', 'ORIG_HEAD']) if (at(name).length) { mkdirSync(dirname(join(to, name)), { recursive: true }); copyFileSync(join(repo.common, name), join(to, name)) }
    const own = join(repo.common, 'config.worktree')
    if (!setting('extensions.worktreeConfig') || !existsSync(own)) return
    copyFileSync(own, join(to, 'config.worktree'))
    run(project, ['config', '--file', join(to, 'config.worktree'), '--unset-all', 'core.bare'])
  }
  const undo = () => {
    if (bare().stdout.trim() === 'true' && bare('false').status) throw Error('Git could not change core.bare')
    if (existsSync(path)) {
      const names = readdirSync(path).filter(name => name !== '.git')
      single(project, names)
      move(path, project, names)
      if (existsSync(join(path, '.git'))) {
        const found = admin()
        if (found) copyIndex(found, repo.common)
        detach()
      }
      rmdirSync(path)
    }
    head()
    hooks(was => was)
    close(repo)
  }
  return locked(repo, () => {
    if (!half(repo)) {
      close(repo)
      if (setting('core.bare')) { tidy(); head(); return { layout: project, main: path, next: 'The project folder already has this layout.' } }
      if (existsSync(journal(repo))) throw Error('Nothing changed. Another program holds ' + journal(repo) + ' open. Close it and try again')
      plan()
    }
    // Only a rerun can find a file in both places. Stop before touching anything, so the user can clear it.
    if (existsSync(path)) single(path, files())
    try {
      quiet('symbolic-ref', 'HEAD', 'refs/heads/unused')
      // Until the first file moves, start over, because a crash may have left a worktree that Git only half made.
      if (!existsSync(path) || readdirSync(path).every(name => name === '.git')) {
        if (existsSync(join(path, '.git'))) detach()
        quiet('worktree', 'add', '--quiet', '--force', '--force', '--no-checkout', ...keepMain, path, repo.main)
        copyIndex(repo.common, admin())
        copyOwn(admin())
      }
      move(project, path, files())
      const set = bare('true')
      if (set.status || git(project, 'rev-parse', '--is-bare-repository') !== 'true') throw Error('Git did not accept core.bare. ' + set.stderr)
      if (status(path) !== json(journal(repo)).before) throw Error('Git sees different files after the move')
      head()
      hooks((was, { hooksFromMain }) => !was ? was : hooksFromMain && !stay.includes(was.split('/')[0]) ? 'main/' + was : was)
      // Links and relative paths can lead somewhere else after the move. Trying it is the only sure test.
      // In main/, each hook is looked up from there first and then from the project folder.
      const now = dir => Object.entries(dir === project ? { ...projectHooks(project).hooks, ...projectHooks(path).hooks } : projectHooks(dir).hooks).sort().join()
      const lost = (json(journal(repo)).found ?? []).find(({ dir, hooks }) => now(dir) !== Object.entries(hooks).sort().join())
      if (lost) throw Object.assign(Error('The setting core.hooksPath would no longer lead to the same project hooks after the move. ' + (lost.full ? 'Run git config core.hooksPath "' + lost.full.replaceAll('\\', '/') + '"' : 'Give it a full path') + ' and run layout again'), { clear: true })
    } catch (error) {
      try { undo() } catch (second) { throw Error(`${error.message}\nCould not put everything back either. No file is lost. ${second.message}`) }
      throw Error('Nothing changed. ' + (error.clear ? '' : 'Close programs that use the project folder and try again. ') + error.message)
    }
    close(repo)
    tidy()
    return { layout: project, main: path, next: 'Local main and every file of the project folder are now in main/. Tools that saved an absolute path, such as a Python virtual environment, need a fresh install.' }
  })
}

// The user's way past the gate. The remembered commit moves too, so later landings keep working.
export function override(repo, commit, reason) {
  if (!says(reason)) throw Error('Write the reason: override COMMIT "reason"')
  const from = git(repo.cwd, 'rev-parse', repo.ref), to = git(repo.cwd, 'rev-parse', '--verify', commit + '^{commit}')
  const root = holder(repo), open = ['-c', 'core.hooksPath=/dev/null']
  settle(repo)
  if (root) {
    const lost = lines(git(root, 'diff', '--name-only', '--no-renames', '--diff-filter=A', from, to)).filter(f => existsSync(join(root, f)))
    if (lost.length) throw Error('Move these untracked files away first: ' + lost.join(', '))
    git(root, ...open, 'reset', '--quiet', '--keep', to)
  }
  else git(repo.cwd, ...open, 'update-ref', repo.ref, to, from)
  repo.remember(to)
  appendFileSync(join(repo.dir, 'overrides'), JSON.stringify({ from, to, reason, at: new Date().toISOString() }) + '\n')
  return { main: to, from, next: 'This commit had no review. Every branch must run check again.' }
}

function land(repo, branch) {
  const head = git(repo.cwd, 'rev-parse', '--verify', 'refs/heads/' + branch)
  const config = json(join(repo.dir, 'config.json'))
  mainFolder(repo)
  // One landing at a time, so a second one never starts between main moving and the hook remembering it.
  const from = locked(repo, () => {
    sort(repo)
    const now = git(repo.cwd, 'rev-parse', repo.ref)
    if (repo.last() !== now && !refusal(repo, now)) repo.remember(now)
    const why = refusal(repo, head)
    if (why) throw Error('Cannot land ' + branch + ': ' + why + '.')
    const root = holder(repo)
    if (root) {
      verifyHooks(root, config, repo.dir)
      git(root, 'merge', '--ff-only', '--no-overwrite-ignore', head)
    }
    else git(repo.cwd, 'push', '--quiet', '.', head + ':' + repo.ref)
    if (git(repo.cwd, 'rev-parse', repo.ref) !== head) throw Error('Main did not move to ' + head)
    // Whatever this branch still carried along is done. Its next commit is new work.
    const known = positions(repo), state = known['refs/heads/' + branch]
    if (state?.left) { delete state.left; writeJson(join(repo.dir, 'logs.json'), known) }
    return now
  })
  prune(repo)
  let backup = 'no origin'
  if (lines(git(repo.cwd, 'remote')).includes('origin')) {
    // In a project folder that is not a checkout, project hooks need main/. But a relative address starts from the folder.
    const project = dirname(repo.common), root = basename(repo.common) === '.git' && git(project, 'rev-parse', '--is-bare-repository') === 'true' && holder(repo)
    const urls = at => run(at, ['remote', 'get-url', '--push', '--all', 'origin']).stdout
    const near = root && (urls(root) !== urls(project) || lines(urls(project)).some(url => !/^~|^[^\\/]{2,}:/.test(url) && !isAbsolute(url)))
    const pushed = run(near ? project : root || repo.cwd, ['push', '--quiet', 'origin', repo.ref + ':' + repo.ref])
    backup = pushed.status ? 'FAILED: ' + pushed.stderr.trim().slice(0, 300) : 'pushed'
  }
  const notes = verdicts(repo, from, git(repo.cwd, 'rev-parse', head + '^{tree}')).flatMap(v => v.notes ?? [])
  return { landed: branch, from, main: head, backup, notes, next: 'Every other branch must run check again.' }
}

const usage = 'Expected install MAIN, check, ready FILE, show BRANCH, verdict FILE, decide BRANCH "text", land BRANCH, layout or, for the user only, override COMMIT "reason"'
export function landing(args, cwd = process.cwd()) {
  // The command comes first, because the guard reads it there.
  const [verb, ...rest] = args, at = rest.indexOf('--as')
  const name = at < 0 ? undefined : rest.splice(at, 2)[1]
  if (verb === 'install') return { installed: install(cwd, rest[0]) }
  const repo = open(cwd)
  if (verb === 'gate') return gate(repo, ...rest)
  const strict = ['check', 'ready', 'verdict', 'land'].includes(verb)
  if (strict || ['show', 'decide', 'layout'].includes(verb)) attend(repo, strict)
  if (verb === 'check') return check(repo)
  if (verb === 'ready' && rest[0]) return ready(repo, resolve(cwd, rest[0]))
  if (verb === 'show' && rest[0]) return show(repo, rest[0])
  if (verb === 'verdict' && rest[0]) return verdict(repo, resolve(cwd, rest[0]), name)
  if (verb === 'decide' && rest.length === 2) return decide(repo, ...rest)
  if (verb === 'land' && rest[0]) return land(repo, rest[0])
  if (verb === 'layout') return layout(repo)
  if (verb === 'override' && rest[0]) {
    if (!process.stdin.isTTY) throw Error('Only the user may override the gate, from their own terminal. If you are the user and this is Git Bash, put winpty in front of the command')
    return override(repo, ...rest)
  }
  throw Error(usage)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = landing(process.argv.slice(2))
    if (result) console.log(JSON.stringify(result, null, 1))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
