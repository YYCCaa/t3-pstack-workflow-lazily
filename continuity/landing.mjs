// Lands reviewed branches on local main. Git calls `gate` and `capture` from the reference-transaction hook.
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const zero = /^0+$/
const passes = ['PASS', 'PASS+NOTES']

function run(cwd, args, options = {}) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, ...options })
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
  renameSync(next, file)
}

export function open(cwd) {
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  const dir = join(common, 'pstack')
  if (!existsSync(join(dir, 'config.json'))) throw Error('This repository has no landing gate. Register a worker or run install')
  const { main } = json(join(dir, 'config.json'))
  return { cwd, common, dir, main, ref: 'refs/heads/' + main,
    last: () => existsSync(join(dir, 'main')) ? readFileSync(join(dir, 'main'), 'utf8').trim() : '' }
}

const hook = `#!/bin/sh
# pstack landing gate. Keep this file. Landing refuses to work without it.
common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 1
dir=$common/pstack
main=refs/heads/$(cat "$dir/branch")
[ "$1" = prepared ] || [ "$1" = committed ] || exit 0
while read -r old new ref; do
  case $ref in
  "$main") node "$dir/landing.mjs" gate "$1" "$new" || exit 1 ;;
  refs/heads/*)
    [ "$1" = prepared ] || continue
    case $new in *[!0]*) ;; *) continue ;; esac
    now=$(git rev-parse -q --verify "$ref") || continue
    tip=$(cat "$dir/main" 2>/dev/null) || continue
    was=$(git merge-base "$now" "$tip") || continue
    is=$(git merge-base "$new" "$tip") || continue
    [ "$was" = "$is" ] || node "$dir/landing.mjs" capture "$ref" "$now" "$is" ;;
  esac
done
`

const clientHooks = ('applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg ' +
  'commit-msg post-commit pre-rebase post-checkout post-merge pre-auto-gc pre-push post-rewrite sendemail-validate ' +
  'fsmonitor-watchman p4-changelist p4-prepare-changelist p4-post-changelist p4-pre-submit post-index-change').split(' ')

function refresh(file, body, executable = false) {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== body) writeFileSync(file, body)
  if (executable && !(statSync(file).mode & 0o111)) chmodSync(file, 0o755)
}

const configured = (cwd, env) => run(cwd, ['config', '--path', '--get', 'core.hooksPath'], { env }).stdout.trimEnd()
function verifyHooks(cwd, config, dir, env) {
  const expected = config.previousHooksPath ? join(dir, 'hooks') : ''
  const target = join(expected || join(dir, '..', 'hooks'), 'reference-transaction')
  if (configured(cwd, env) !== expected || !existsSync(target) || !readFileSync(target, 'utf8').endsWith(hook))
    throw Error('Landing gate is inactive. Register a worker to restore the hooks')
}

export function install(cwd, main, env = process.env) {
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
  if (!config.previousHooksPath && custom && resolve(cwd, custom) !== managed) config.previousHooksPath = custom
  if (!config.previousHooksPath && existsSync(target) && !readFileSync(target, 'utf8').includes('pstack landing gate'))
    config.previousHooksPath = original
  const previous = config.previousHooksPath
  const folder = previous ? managed : original
  for (const name of ['ready', 'verdicts', 'pre', 'decisions']) mkdirSync(join(dir, name), { recursive: true })
  mkdirSync(folder, { recursive: true })
  refresh(join(dir, 'landing.mjs'), readFileSync(fileURLToPath(import.meta.url), 'utf8'))
  refresh(join(dir, 'branch'), main)
  if (!existsSync(join(dir, 'main'))) writeFileSync(join(dir, 'main'), tip)
  let body = hook
  if (previous) {
    const path = previous.replaceAll("'", "'\\''")
    for (const name of clientHooks)
      refresh(join(folder, name), "#!/bin/sh\nold='" + path + "/" + name + "'\n" +
        '[ -x "$old" ] || exit 0\nexec "$old" "$@"\n', true)
    // Git sends the transaction on stdin. Replay it to both hooks, including aborts.
    body = "#!/bin/sh\nold='" + path + "/reference-transaction'\n" +
      'if [ -x "$old" ]; then\n  rows=$(cat) || exit 1\n  printf "%s\\n" "$rows" | "$old" "$@" || exit 1\n' +
      '  exec <<EOF\n$rows\nEOF\nfi\n' + hook
  }
  refresh(join(folder, 'reference-transaction'), body, true)
  if (!existsSync(file) || JSON.stringify(json(file)) !== JSON.stringify(config)) writeJson(file, config)
  if (previous && custom !== managed) invoke('config', '--local', 'core.hooksPath', managed)
  verifyHooks(cwd, config, dir, env)
  return dir
}

const key = (base, tree) => base + '-' + tree
const branchFile = (repo, folder, branch) => join(repo.dir, folder, encodeURIComponent(branch))

function verdicts(repo, base, tree) {
  const dir = join(repo.dir, 'verdicts', key(base, tree))
  return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.json')).map(n => json(join(dir, n))) : []
}

// Returns why `next` may not become main, or nothing when it may.
export function refusal(repo, next) {
  const base = repo.last()
  if (!base || base === next) return
  if (run(repo.cwd, ['merge-base', '--is-ancestor', base, next]).status)
    return 'it is not built on current ' + repo.main + '. Rebase the branch, then run ready and get a new verdict'
  const tree = git(repo.cwd, 'rev-parse', next + '^{tree}')
  if (!existsSync(join(repo.dir, 'ready', key(base, tree) + '.json')))
    return 'these exact files were never filed with ready against current ' + repo.main
  const found = verdicts(repo, base, tree)
  const failed = found.find(v => v.verdict === 'FAIL')
  if (failed) return 'reviewer ' + failed.reviewer + ' filed FAIL. Fix it, or have that reviewer file a new verdict'
  if (!found.some(v => passes.includes(v.verdict))) return 'no reviewer has passed these exact files against current ' + repo.main
}

function gate(repo, state, next) {
  // Packing refs looks like a deletion. The remembered commit still guards the next update.
  if (zero.test(next)) return
  if (state === 'committed') return writeFileSync(join(repo.dir, 'main'), next)
  const why = refusal(repo, next)
  if (why) throw Error('pstack gate refused ' + repo.main + ': ' + why + '.')
}

const records = file => existsSync(file) ? lines(readFileSync(file, 'utf8')).map(line => JSON.parse(line)) : []

// Runs before a branch moves onto newer main, whether by rebase, merge or reset.
function capture(repo, ref, old, onto) {
  // A branch with no work of its own, such as a new worker's empty branch, has nothing to remember.
  if (!run(repo.cwd, ['merge-base', '--is-ancestor', old, repo.last() || onto]).status) return
  const branch = ref.slice('refs/heads/'.length)
  const file = branchFile(repo, 'pre', branch)
  const seen = records(file)
  if (seen.some(r => r.old === old && r.onto === onto)) return
  appendFileSync(file, JSON.stringify({ old, onto }) + '\n')
  run(repo.cwd, ['update-ref', 'refs/pstack/pre/' + branch + '/' + seen.length, old])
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

// A replacement worker continues on its own branch. Its history still names the branches it took over.
function lineage(repo, branch, head) {
  const main = git(repo.cwd, 'rev-parse', repo.ref)
  const inside = (old, tip) => !run(repo.cwd, ['merge-base', '--is-ancestor', old, tip]).status
  const names = new Set([branch]), tips = [head]
  const others = new Set(['pre', 'decisions'].flatMap(folder => readdirSync(join(repo.dir, folder))).map(decodeURIComponent))
  for (let grew = true; grew;) {
    grew = false
    for (const name of names) for (const { old } of records(branchFile(repo, 'pre', name))) if (!tips.includes(old)) tips.push(old)
    for (const name of others) if (!names.has(name)) {
      const tip = run(repo.cwd, ['rev-parse', '-q', '--verify', 'refs/heads/' + name]).stdout.trim()
      if (tip && !inside(tip, main) && tips.some(t => inside(tip, t))) grew = !!names.add(name)
    }
  }
  return [...names]
}

function gather(repo, branch, head) {
  const found = new Map()
  const main = git(repo.cwd, 'rev-parse', repo.ref)
  const names = lineage(repo, branch, head)
  const pairs = names.flatMap(name => records(branchFile(repo, 'pre', name)))
  if (run(repo.cwd, ['merge-base', '--is-ancestor', main, head]).status) pairs.push({ old: head, onto: main })
  for (const { old, onto } of pairs) for (const item of conflicts(repo.cwd, onto, old)) found.set(item.id, item)
  // The exact commands, because a worker that guesses the starting commit reads an empty log.
  const from = pairs.length && git(repo.cwd, 'merge-base', '--octopus', main, ...pairs.map(p => p.old))
  const files = [...new Set([...found.keys()].map(id => /^(?:text|both):(.+)$/.exec(id)?.[1]).filter(Boolean))]
  const read = found.size ? [`git log -p --reverse ${from}..${main}${files.length ? ' -- ' + files.map(f => JSON.stringify(f)).join(' ') : ''}`,
    `git log -p --reverse ${from}..${pairs.at(-1).old}`] : []
  return { items: [...found.values()], read, before: pairs.map(p => p.old), decisions: names.flatMap(name => records(branchFile(repo, 'decisions', name))) }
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
  const { items, read, decisions } = gather(repo, at.branch, at.head)
  return { branch: at.branch, main: at.main, upToDate: at.upToDate, items, read, decisions,
    next: at.upToDate ? 'Answer every item, then run ready.' : 'Run the read commands to see what main and your branch each did. Then run git rebase ' + repo.main + ' and fix the conflict markers yourself.' }
}

function ready(repo, file) {
  const at = position(repo)
  if (!at.branch || at.branch === repo.main) throw Error('Run ready from the branch you want to land')
  if (!at.upToDate) throw Error('Main moved. Run check, then git rebase ' + repo.main)
  if (git(repo.cwd, 'status', '--porcelain', '--untracked-files=no')) throw Error('Commit your changes first')
  const marked = run(repo.cwd, ['grep', '-IlE', '^(<{7}|>{7}) ', 'HEAD', '--', ...lines(git(repo.cwd, 'diff', '--name-only', '--diff-filter=d', at.main, 'HEAD'))]).stdout.trim()
  if (marked) throw Error('Conflict markers remain in ' + marked)
  const commits = log(repo.cwd, at.main + '..HEAD')
  const contracts = commits.flatMap(c => c.contracts)
  if (!commits.length) throw Error('Nothing to land')
  if (!contracts.length) throw Error('Add a Contract: line to a commit message. Say what existing callers must now do differently, naming symbols in backticks, or write Contract: none')
  const { answers, tests } = json(file)
  const { items, before, decisions } = gather(repo, at.branch, at.head)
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
  writeJson(join(repo.dir, 'ready', key(at.main, at.tree) + '.json'), {
    branch: at.branch, base: at.main, head: at.head, tree: at.tree, before, contracts, items, answers, decisions, tests: results,
    worker: who() ?? 'unknown', at: new Date().toISOString() })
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
  if (reviewer === record.worker) throw Error('The worker that filed ready cannot review it')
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
  writeJson(join(dir, encodeURIComponent(reviewer).slice(-120) + '.json'), { verdict: result, reviewer, base: record.base, head: record.head, tree: record.tree, checks, findings, answers, at: new Date().toISOString() })
  return { verdict: result, branch: record.branch, head: record.head }
}

function decide(repo, branch, text) {
  git(repo.cwd, 'rev-parse', '--verify', 'refs/heads/' + branch)
  if (!says(text)) throw Error('Write the decision')
  appendFileSync(branchFile(repo, 'decisions', branch), JSON.stringify({ main: git(repo.cwd, 'rev-parse', repo.ref), decision: text, at: new Date().toISOString() }) + '\n')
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
  if (root) git(root, ...open, 'reset', '--quiet', '--keep', to)
  else git(repo.cwd, ...open, 'update-ref', repo.ref, to, from)
  writeFileSync(join(repo.dir, 'main'), to)
  appendFileSync(join(repo.dir, 'overrides'), JSON.stringify({ from, to, reason, at: new Date().toISOString() }) + '\n')
  return { main: to, from, next: 'This commit had no review. Every branch must run check again.' }
}

function land(repo, branch) {
  const head = git(repo.cwd, 'rev-parse', '--verify', 'refs/heads/' + branch)
  const from = git(repo.cwd, 'rev-parse', repo.ref)
  const config = json(join(repo.dir, 'config.json'))
  verifyHooks(repo.cwd, config, repo.dir)
  const why = refusal(repo, head)
  if (why) throw Error('Cannot land ' + branch + ': ' + why + '.')
  const root = holder(repo)
  if (root) {
    verifyHooks(root, config, repo.dir)
    git(root, 'merge', '--ff-only', head)
  }
  else git(repo.cwd, 'push', '--quiet', '.', head + ':' + repo.ref)
  if (git(repo.cwd, 'rev-parse', repo.ref) !== head) throw Error('Main did not move to ' + head)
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
  if (verb === 'capture') return capture(repo, ...rest)
  if (verb === 'check') return check(repo)
  if (verb === 'ready' && rest[0]) return ready(repo, resolve(cwd, rest[0]))
  if (verb === 'show' && rest[0]) return show(repo, rest[0])
  if (verb === 'verdict' && rest[0]) return verdict(repo, resolve(cwd, rest[0]), name)
  if (verb === 'decide' && rest.length === 2) return decide(repo, ...rest)
  if (verb === 'land' && rest[0]) return land(repo, rest[0])
  if (verb === 'override' && rest[0]) {
    if (!process.stdin.isTTY) throw Error('Only the user may override the gate, from their own terminal')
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
