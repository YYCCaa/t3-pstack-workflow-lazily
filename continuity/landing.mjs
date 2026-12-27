// Lands reviewed branches on local main. The reference-transaction hook calls `gate` and appends branch moves to `moves`.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const zero = /^0+$/
const passes = ['PASS', 'PASS+NOTES']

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

// Runs on every ref update, so it starts no process unless main itself moves.
const hook = (main, dir) => `#!/bin/sh
# pstack landing gate. Keep this file. Landing refuses to work without it.
[ "$1" = prepared ] || [ "$1" = committed ] || exit 0
dir=\${0%/*}/${dir}
while read -r old new ref; do
  case $ref in
  ${anyCase('refs/heads/' + main)}) node "$dir/landing.mjs" gate "$1" "$new" || exit 1 ;;
  refs/heads/*)
    [ "$1" = prepared ] || continue
    case $old in *[!0]*) ;; *) old=; [ -f "$dir/../$ref" ] && read -r old < "$dir/../$ref" ;; esac
    case $new in *[!0]*) ;; *) [ -z "$old" ] || echo "$old $ref" > "$dir/deleted"; continue ;; esac
    [ -z "$old" ] || [ "$old" = "$new" ] || echo "$old $new" >> "$dir/moves" ;;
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
  try { verifyHooks(repo.cwd, config, repo.dir) } catch { install(repo.cwd, repo.main) }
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
  const old = name => previous ? (config.hooksFromMain ? '"${0%/*}/../../.."/' : '') + quote(previous + '/' + name) : '"${0%/*}/' + name + '.user"'
  if (previous) {
    const from = resolve(config.hooksFromMain ? dirname(common) : cwd, previous)
    const extra = existsSync(from) && statSync(from).isDirectory() ? readdirSync(from).filter(name => sameName.test(name) && statSync(join(from, name)).isFile()) : []
    const names = new Set([...clientHooks, ...extra])
    for (const name of readdirSync(folder)) if (sameName.test(name) && !names.has(name)) rmSync(join(folder, name))
    for (const name of names)
      refresh(join(folder, name), '#!/bin/sh\nold=' + old(name) + '\n[ -x "$old" ] || exit 0\nexec "$old" "$@"\n', true)
  } else if (existsSync(target) && !readFileSync(target, 'utf8').includes('pstack landing gate')) {
    copyFileSync(target, target + '.user')
    chmodSync(target + '.user', 0o755)
  }
  // Git sends the transaction on stdin. Replay it to both hooks, including aborts.
  const both = previous || existsSync(target + '.user')
  const body = (both ? '#!/bin/sh\nold=' + old('reference-transaction') + '\n' +
    'if [ -x "$old" ]; then\n  rows=$(cat) || exit 1\n  printf "%s\\n" "$rows" | "$old" "$@" || exit 1\n' +
    '  exec <<EOF\n$rows\nEOF\nfi\n' : '') + hook(main, previous ? '..' : '../pstack')
  refresh(join(folder, 'reference-transaction'), body, true)
  if (!existsSync(file) || JSON.stringify(json(file)) !== JSON.stringify(config)) writeJson(file, config)
  if (previous && custom !== managed) invoke('config', '--local', 'core.hooksPath', managed)
  verifyHooks(cwd, config, dir, env)
  return dir
}

const key = (base, tree) => base + '-' + tree

function verdicts(repo, base, tree) {
  const dir = join(repo.dir, 'verdicts', key(base, tree))
  return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.json')).map(n => json(join(dir, n))) : []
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
  if (!found.some(v => passes.includes(v.verdict) && !workers.includes(v.reviewer))) return 'no reviewer has passed these exact files against current ' + repo.main
}

function gate(repo, state, next) {
  if (zero.test(next)) {
    // Packing refs also deletes the loose file, but only after packed-refs holds the same commit and is unlocked.
    if (state === 'committed') return
    const packed = join(repo.common, 'packed-refs')
    const kept = !existsSync(packed + '.lock') && existsSync(packed) &&
      lines(readFileSync(packed, 'utf8')).includes(git(repo.cwd, 'rev-parse', repo.ref) + ' ' + repo.ref)
    if (kept) return
    // A forced rename deletes the renamed branch first, and Git does not put it back when a hook refuses the rest.
    const file = join(repo.dir, 'deleted')
    const [old, ref] = existsSync(file) && Date.now() - statSync(file).mtimeMs < 3000 ? readFileSync(file, 'utf8').trim().split(' ') : []
    const back = ref && run(repo.cwd, ['rev-parse', '-q', '--verify', ref]).status && !run(repo.cwd, ['update-ref', ref, old]).status
    throw Error('pstack gate refused to delete or replace ' + repo.main + '.' + (back ? ' Kept ' + ref.slice(11) + '.' : ''))
  }
  if (state === 'committed') return repo.remember(next)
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

// Turns the moves the hook noted into history. Keeps rewrites and moves onto newer main, and drops ordinary commits.
const settle = repo => locked(repo, () => sort(repo))
function sort(repo) {
  const moves = join(repo.dir, 'moves')
  if (existsSync(moves)) place(moves, moves + '.' + process.pid + '.' + Date.now())
  // Includes files a stopped command left behind.
  const taken = readdirSync(repo.dir).filter(name => /^moves\.[\d.]+$/.test(name)).map(name => join(repo.dir, name))
  if (!taken.length) return
  const pairs = [...new Set(taken.flatMap(file => lines(readFileSync(file, 'utf8'))).map(l => l.trim()))].map(l => l.split(' '))
    .filter(p => p.length === 2 && p.every(c => /^[0-9a-f]{40,}$/.test(c)))
  const graph = unlanded(repo, pairs.flat()), kept = []
  for (const [old, next] of pairs) {
    const before = graph.get(old)?.join(' '), after = graph.get(next)?.join(' ')
    if (before === undefined || after === undefined || after === old) continue
    let onto = null
    if (before !== after) {
      const base = run(repo.cwd, ['merge-base', next, repo.ref]).stdout.trim()
      if (base && !inside(repo, base, old)) onto = base
      const past = new Set()
      reach(graph, past, next)
      if (!onto && past.has(old)) continue
    }
    kept.push({ old, next, onto, at: new Date().toISOString() })
  }
  if (kept.length) {
    const named = run(repo.cwd, ['update-ref', '--stdin'], { input: [...new Set(kept.map(m => m.old))].map(c => `update refs/pstack/pre/${c} ${c}\n`).join('') })
    if (named.status) throw Error(named.stderr.trim())
    appendFileSync(join(repo.dir, 'history'), kept.map(m => JSON.stringify(m) + '\n').join(''))
  }
  for (const file of taken) rmSync(file, { force: true })
}

// Drops history that no unlanded branch needs. Reads the branches before sorting their moves, and keeps a day's worth,
// so a branch that is rewritten at this moment loses nothing.
function prune(repo) {
  locked(repo, () => {
    const tips = lines(git(repo.cwd, 'for-each-ref', '--format=%(objectname)', 'refs/heads'))
    sort(repo)
    const files = ['history', 'decisions'].map(name => join(repo.dir, name))
    const [moves, notes] = files.map(records)
    const { seen, mine } = trace(moves, unlanded(repo, [...tips, ...moves.flatMap(m => [m.old, m.next]), ...notes.map(n => n.head)]), tips)
    const fresh = row => Date.now() - Date.parse(row.at) < 24 * 3600_000
    const rows = [moves.filter(m => mine.has(m) || fresh(m)), notes.filter(n => seen.has(n.head) || fresh(n))]
    for (const [i, file] of files.entries()) if (existsSync(file)) {
      writeFileSync(file + '.new', rows[i].map(row => JSON.stringify(row) + '\n').join(''))
      place(file + '.new', file)
    }
    const keep = new Set(rows[0].map(m => m.old))
    const gone = lines(git(repo.cwd, 'for-each-ref', '--format=%(refname)', 'refs/pstack/pre')).filter(ref => !keep.has(ref.split('/').pop()))
    if (gone.length) run(repo.cwd, ['update-ref', '--stdin'], { input: gone.map(ref => 'delete ' + ref + '\n').join('') })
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
  const decisions = notes.filter(n => seen.has(n.head))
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
    '\nWrite the whole message to a file, then run git commit --amend -F FILE. For an older commit, squash with git reset --soft and commit again')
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
  const { verdict: result, checks, findings = [], answers } = input
  if (![...passes, 'FAIL'].includes(result)) throw Error('verdict must be PASS, PASS+NOTES or FAIL')
  if (!Array.isArray(checks) || !checks.length || !checks.every(c => says(c.did) && says(c.saw, 2))) throw Error('Add checks you ran yourself: [{"did": "...", "saw": "..."}]')
  if (!Array.isArray(findings) || !findings.every(f => says(f.where, 2) && says(f.problem) && typeof f.blocking === 'boolean')) throw Error('Each finding needs where, problem and blocking')
  if (findings.some(f => f.blocking) !== (result === 'FAIL')) throw Error('FAIL needs a blocking finding, and a pass cannot have one')
  if (result !== 'FAIL') answered(record.items, answers)
  const dir = join(repo.dir, 'verdicts', key(record.base, record.tree))
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, createHash('sha256').update(reviewer).digest('hex').slice(0, 32) + '.json'), { verdict: result, reviewer, base: record.base, head: record.head, tree: record.tree, checks, findings, answers, at: new Date().toISOString() })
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

function holder(repo) {
  return git(repo.cwd, 'worktree', 'list', '--porcelain').split('\n\n').find(w => w.split('\n').includes('branch ' + repo.ref))
    ?.split('\n')[0].slice('worktree '.length)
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
    return now
  })
  prune(repo)
  let backup = 'no origin'
  if (lines(git(repo.cwd, 'remote')).includes('origin')) {
    const pushed = run(repo.cwd, ['push', '--quiet', 'origin', repo.ref + ':' + repo.ref])
    backup = pushed.status ? 'FAILED: ' + pushed.stderr.trim().slice(0, 300) : 'pushed'
  }
  return { landed: branch, from, main: head, backup, next: 'Every other branch must run check again.' }
}

const usage = 'Expected install MAIN, check, ready FILE, show BRANCH, verdict FILE, decide BRANCH "text", land BRANCH or, for the user only, override COMMIT "reason"'
export function landing(args, cwd = process.cwd()) {
  const at = args.indexOf('--as')
  const name = at < 0 ? undefined : args.splice(at, 2)[1]
  const [verb, ...rest] = args
  if (verb === 'install') return { installed: install(cwd, rest[0]) }
  const repo = open(cwd)
  if (verb === 'gate') return gate(repo, ...rest)
  const strict = ['check', 'ready', 'verdict', 'land'].includes(verb)
  if (strict || ['show', 'decide'].includes(verb)) attend(repo, strict)
  if (verb === 'check') return check(repo)
  if (verb === 'ready' && rest[0]) return ready(repo, resolve(cwd, rest[0]))
  if (verb === 'show' && rest[0]) return show(repo, rest[0])
  if (verb === 'verdict' && rest[0]) return verdict(repo, resolve(cwd, rest[0]), name)
  if (verb === 'decide' && rest.length === 2) return decide(repo, ...rest)
  if (verb === 'land' && rest[0]) return land(repo, rest[0])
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
