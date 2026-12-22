import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sameCheckout, within } from './store.mjs'
import { assignment, desktopRoleAllowed, verificationRole } from './t3.mjs'
import { artifactInput, assigned, auditInput, guides, linkedCheckout, matchesAssignment, readInput, verificationInput } from './continuity.mjs'
import { assertLease, assertVerified, git } from './git-checks.mjs'

const duration = 5 * 60_000
const repoName = /^[\w.-]+\/[\w.-]+$/
const oid = /^[a-f0-9]{40}$/

function checkOrigin(cwd, repo) {
  const url = git(cwd, ['remote', 'get-url', 'origin'])
  const slug = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i,
  )?.[1]
  if (slug?.toLowerCase() !== repo.toLowerCase()) throw Error('Origin differs from PR repository')
}

function canAttest(worker, delegation) {
  return worker?.kind === 'worker' && worker.readOnly && !worker.plain && !worker.sandbox &&
    (!delegation?.desktop || (worker.assignmentId && worker.goal === delegation.goal)) &&
    (worker.role === 'verifier' ||
      (delegation?.desktop && ['auditor', 'tester'].includes(worker.role))) &&
    matchesAssignment(delegation, worker)
}

const prKey = (repo, pr) => repo.toLowerCase() + '#' + pr
const suiteKey = file => process.platform === 'win32' ? file.toLowerCase() : file

function revoke(gate, key) {
  if (gate.receipts) delete gate.receipts[key]
  if (gate.pending?.key === key) delete gate.pending
}

function targetInput([repo, pr, baseName, head, base, files, ...extra]) {
  const suites = files?.split(' ').map(suiteKey).sort()
  if (extra.length || !repoName.test(repo) || !/^[1-9]\d*$/.test(pr) ||
      !/^\w[\w./-]*$/.test(baseName) || !oid.test(head) || !oid.test(base) ||
      !suites?.length || !verificationInput(['node', '--test', ...suites]) ||
      new Set(suites).size !== suites.length) throw Error('Expected OWNER/REPO PR TRUNK HEAD BASE "test files"')
  return { key: prKey(repo, pr), head, base, baseName, suites }
}

export function requireSuites(s, id, values) {
  const { key, ...target } = targetInput(values)
  s.updateGate(id, (gate, owner) => {
    if (owner.kind !== 'main' || !sameCheckout(realpathSync.native(process.cwd()), owner.cwd))
      throw Error('Run from the active desktop main project root')
    const previous = gate.targets?.[key]
    if (previous?.runs && sameTarget(previous, target)) return gate
    gate.targets ??= {}
    gate.targets[key] = { ...target, runs: {} }
    revoke(gate, key)
    return gate
  })
  return { key, ...target }
}

function sameTarget(a, b) {
  return a.head === b.head && a.base === b.base && a.baseName === b.baseName &&
    JSON.stringify(a.suites) === JSON.stringify(b.suites)
}

export function startRuns(s, worker, files) {
  if (!files.length || !canAttest(worker, assigned(s.thread))) return
  const head = git(worker.cwd, ['rev-parse', 'HEAD'])
  if (git(worker.cwd, ['status', '--porcelain', '-uall'])) return
  const names = [...new Set(files.map(suiteKey))]
  return s.updateRuns(worker.id, gate => {
    const matches = Object.entries(gate.targets).filter(([, target]) =>
      target.head === head && target.runs && names.some(file => target.suites.includes(file)))
    if (!matches.length) return
    // Extra files in the same command supply diagnostics for the approval prompt.
    const required = new Set(matches.flatMap(([, target]) => target.suites))
    const id = randomUUID()
    const startedAt = Date.now()
    for (const [key, target] of matches) {
      revoke(gate, key)
      const runs = Object.assign(Object.create(null), target.runs)
      for (const file of names) {
        if (required.has(file) && !target.suites.includes(file)) continue
        runs[file] = { id, verifier: worker.id, argv: ['node', '--test', file], startedAt, exitCode: null }
      }
      target.runs = runs
    }
    return { id, keys: matches.map(([key]) => key), names, verifier: worker.id, cwd: worker.cwd, head }
  })
}

export function completeRun(s, batch, file, { exitCode, stdout }) {
  if (git(batch.cwd, ['rev-parse', 'HEAD']) !== batch.head || git(batch.cwd, ['status', '--porcelain', '-uall'])) {
    console.error(file + ': HEAD changed or worktree dirty. Run left unfinished.')
    return
  }
  const summary = /(?:^|\n)# tests \d+\n# suites \d+\n# pass (\d+)\n# fail (\d+)\n# cancelled 0\n# skipped (\d+)\n# todo \d+\n# duration_ms [\d.]+$/.exec(
    stdout.replaceAll('\r\n', '\n').trimEnd())
  return s.updateRuns(batch.verifier, gate => {
    const recorded = []
    for (const key of batch.keys) {
      const target = gate.targets[key]
      const run = target?.runs?.[file]
      if (run?.id !== batch.id) continue
      run.exitCode = exitCode
      if (summary) [run.pass, run.fail, run.skipped] = summary.slice(1).map(Number)
      recorded.push(key)
    }
    return recorded
  })
}

function passing(file, run) {
  return run?.exitCode === 0 && run.fail === 0 && Number.isSafeInteger(run.pass) && run.pass > 0 &&
    Number.isSafeInteger(run.skipped) && run.skipped >= 0 && Number.isSafeInteger(run.startedAt) &&
    JSON.stringify(run.argv) === JSON.stringify(['node', '--test', file])
}

function checkRuns(gate, key, { head, base, baseName, verifier }) {
  const target = gate.targets?.[key]
  if (!verifier || !target?.runs || !Array.isArray(target.suites) || !target.suites.length ||
      target.head !== head || target.base !== base || target.baseName !== baseName)
    throw Error('Missing matching verification target for ' + key)
  const failed = target.suites.filter(file =>
    target.runs[file]?.verifier !== verifier || !passing(file, target.runs[file]))
  if (failed.length) throw Error('Missing or failing verification runs: ' + failed.join(', '))
}

export function attest(s, parent, id, [repo, pr, baseName, head, base, verdict, ...extra]) {
  const worker = s.read()
  const delegation = assigned(s.thread)
  if (
    worker?.id !== id ||
    !canAttest(worker, delegation) ||
    worker.thread !== s.thread ||
    worker.parentThread !== parent.thread ||
    !s.live(worker) ||
    worker.reason === 'handoff'
  )
    throw Error('Active verifier required')
  if (delegation.desktop && !sameCheckout(realpathSync.native(process.cwd()), linkedCheckout(delegation)))
    throw Error('Run from the assigned worktree root')
  if (
    extra.length ||
    !repoName.test(repo) ||
    !/^[1-9]\d*$/.test(pr) ||
    !baseName ||
    !oid.test(head) ||
    !oid.test(base) ||
    !['PASS', 'PASS+NOTES', 'FAIL'].includes(verdict)
  )
    throw Error('Invalid verdict')
  checkOrigin(worker.cwd, repo)
  if (git(worker.cwd, ['rev-parse', 'HEAD']) !== head || git(worker.cwd, ['status', '--porcelain', '-uall']))
    throw Error('Verify the exact clean PR head')
  git(worker.cwd, ['merge-base', '--is-ancestor', base, head])
  const key = prKey(repo, pr)
  parent.updateGate(worker.parentId, (gate, owner) => {
    const current = s.read()
    if (
      owner.kind !== 'main' ||
      !s.live(worker) ||
      current?.id !== id ||
      !canAttest(worker, assigned(s.thread)) ||
      sameCheckout(worker.cwd, owner.cwd)
    )
      throw Error('Separate verifier checkout required')
    const receipt = { head, base, baseName, verdict, verifier: id }
    if (verdict !== 'FAIL') checkRuns(gate, key, receipt)
    else revoke(gate, key)
    return { ...gate, receipts: { ...gate.receipts, [key]: receipt } }
  })
  return { recorded: key, verdict, head, base }
}

function inspectPR(repo, pr) {
  return JSON.parse(
    execFileSync(
      'gh',
      [
        'pr',
        'view',
        pr,
        '--repo',
        repo,
        '--json',
        'number,url,state,isDraft,headRefOid,baseRefOid,baseRefName,mergeStateStatus,reviewDecision',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 6000,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ),
  )
}

function verifyMerge(args, task, inspect) {
  const { repository: repo, number, expectedHeadSha: sha, method, auto = false, stack = false, ...extra } = args
  if (typeof repo !== 'string' || !repoName.test(repo) || !Number.isSafeInteger(number) || number < 1 ||
      typeof sha !== 'string' || !oid.test(sha) || method !== 'squash' ||
      auto !== false || stack !== false || Object.keys(extra).length)
    throw Error('Specify one local repository, PR number, squash method and exact expectedHeadSha')
  const pr = String(number)
  const key = prKey(repo, pr)
  const receipt = task.gate?.receipts?.[key]
  if (!receipt || !['PASS', 'PASS+NOTES'].includes(receipt.verdict) || receipt.head !== sha)
    throw Error('Missing passing verifier receipt for this head')
  checkRuns(task.gate, key, receipt)
  checkOrigin(task.cwd, repo)
  const current = inspect(repo, pr)
  if (
    current.number !== number ||
    current.url?.toLowerCase() !== 'https://github.com/' + repo.toLowerCase() + '/pull/' + pr ||
    current.state !== 'OPEN' ||
    current.isDraft !== false ||
    current.mergeStateStatus !== 'CLEAN' ||
    ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(current.reviewDecision) ||
    current.baseRefName !== receipt.baseName
  )
    throw Error('PR destination or readiness changed')
  assertVerified(task.cwd, receipt.head, receipt.base, current.headRefOid, current.baseRefOid)
  return key
}

export function approve(s, prompt) {
  const code = /^approve pstack ([a-f0-9-]{36})$/i.exec(prompt?.trim?.() ?? '')?.[1]
  if (!code) return false
  const task = s.read()
  if (!task || task.kind !== 'main') return false
  let accepted = false
  s.updateGate(task.id, (gate) => {
    const p = gate.pending
    if (p?.code !== code || p.until <= Date.now()) return gate
    accepted = true
    return { ...gate, pending: { ...p, approved: true } }
  })
  return accepted
}

function request(s, task, scope, key) {
  const digest = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  let denied
  s.updateGate(task.id, (gate, current) => {
    if (!s.canWrite(current)) throw Error('Checkout unavailable')
    if (JSON.stringify(gate.receipts?.[key]) !== JSON.stringify(task.gate.receipts[key]) ||
        JSON.stringify(gate.targets?.[key]) !== JSON.stringify(task.gate.targets[key]))
      throw Error('Verification changed')
    const p = gate.pending
    if (p?.digest === digest && p.until > Date.now() && p.approved) {
      const { pending, ...rest } = gate
      return rest
    }
    const pending =
      p?.digest === digest && p.until > Date.now()
        ? p
        : { key, code: randomUUID(), digest, until: Date.now() + duration }
    denied =
      'Show the operator this exact action and its target. To authorize once within five minutes, they must reply "approve pstack ' +
      pending.code +
      '". Park before waiting.'
    const target = gate.targets[key]
    const results = Object.entries(target.runs)
      .filter(([file, run]) => target.suites.includes(file) || !passing(file, run))
      .map(([file, run]) => file + ': ' + (run.pass ?? '?') + ' passed, ' + (run.fail ?? '?') +
        ' failed, ' + (run.skipped ?? '?') + ' skipped, exit ' + (run.exitCode ?? 'unfinished'))
    denied = [key + ' at ' + target.head, ...results, denied].join('\n')
    return { ...gate, pending }
  })
  if (denied) throw Error(denied)
}

const destructive =
  /(?:^|[\s;|&("'/\\])(?:rm|rmdir|del|erase|remove-item|rd|unlink|clear-content|remove-itemproperty|truncate|format-volume|dropdb|terraform\s+(?:apply|destroy)|kubectl\s+(?:apply|delete|replace)|(?:npm|pnpm|yarn|cargo|dotnet)\s+publish|(?:vercel|netlify|wrangler|flyctl|fly)\s+(?:deploy|publish)|deploy|git(?:\.exe)?\s+(?:clean|reset\s+--hard|branch\s+-(?:d|D)|checkout\s+-f|restore)|gh\s+(?:repo|release|branch)\s+delete|drop\s+(?:database|table)|delete\s+from)\b/i
const changedTool =
  /(?:^|_)(?:delete|destroy|deploy|publish|send_message|send_email|force_push|remove|drop)(?:_|$)/i
const readTool = /^(?:Read|Glob|Grep|read_file|list_dir|grep_search|find_by_name|view_file)$/i

const coordination = /^(?:task_status|task_cancel|t3_thread_(?:read|wait|send)|orchestrator_capabilities|update_plan|wait_agent|send_message)$/i

export const modules = [
  'store.mjs',
  't3.mjs',
  'usage.mjs',
  'continuity.mjs',
  'pretool.mjs',
  'guard.mjs',
  'git-checks.mjs',
]
const hooks = dirname(fileURLToPath(import.meta.url))

// One word that Bash, PowerShell and cmd all read as literal text. Quotes may hold prose, but no
// expansion, no early closing quote (including PowerShell's curly ones) and no line break.
const word = String.raw`"[^"$\x60\r\n\u201c-\u201e]*(?<!\\)"|'[^'"$\x60;&|<>()\r\n\u2018-\u201e]*'|[\w.:/\\=+%,-]+`
const oneCommand = new RegExp(`^(?:${word})(?: +(?:${word}))*$`)

function words(command) {
  const text = command.trim()
  if (!oneCommand.test(text) || /%[a-z_][^%]*%/i.test(text)) return []
  return text.match(new RegExp(word, 'g')).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'))
}

function inspects([exe, ...rest]) {
  if (/^git$/i.test(exe)) {
    const [command, ...args] = rest
    if (!/^(?:status|diff|log|rev-parse)$/.test(command)) return false
    return args.every((arg) =>
      !arg.startsWith('-') ||
      /^(?:--(?:short|branch|porcelain|stat|name-only|name-status|oneline|show-toplevel|abbrev-ref|no-color|no-ext-diff|no-textconv|cached|staged|check)?|-[sb]+|-n\d*|-\d+)$/.test(arg),
    )
  }
  return /^(?:cat|head|tail|ls|pwd|Get-Content|Get-ChildItem)$/i.test(exe)
}

function realTarget(path) {
  for (let location = path; ; location = dirname(location)) {
    try {
      return realpathSync.native(location)
    } catch (error) {
      if (error.code !== 'ENOENT' || dirname(location) === location) throw error
    }
  }
}

const fileEdit = /^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|write_file|replace_file_content|write_to_file)$/i

function targets(tool, args, shell, cwd) {
  const paths = [args.Path, args.file_path, args.path, args.notebook_path, args.TargetFile, args.AbsolutePath]
  const files = paths.filter((path) => typeof path === 'string' && path.trim())
  if (fileEdit.test(tool) && !files.length) throw Error('Missing worker target path')
  if (tool === 'apply_patch') {
    const patch = args.command ?? args.patch
    const headers = /^\*\*\* (?:Add File|Update File|Delete File|Move to):([^\r\n]*)/gm
    const edits = typeof patch === 'string' ? [...patch.matchAll(headers)].map((m) => m[1].trim()) : []
    if (!edits.length || edits.includes('')) throw Error('Missing patch target path')
    files.push(...edits)
  }
  if (shell) files.push(cwd)
  return files.map((file) => resolve(cwd, file))
}

const cliPath = join(hooks, 'continuity.mjs')
const cliCommand = `node "${cliPath}"`
const explicitCommand = `"${process.execPath}" "${cliPath}"`.replaceAll('\\', '/')
const exactPath = (value, path) => value && sameCheckout(
  process.platform === 'win32' ? value.replaceAll('/', '\\') : value, path,
)

function workerGuide(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false
  const local = guides.get('worker')
  const file = resolve(path)
  if (sameCheckout(file, local)) return true
  const name = relative(homedir(), file).replaceAll('\\', '/')
  const suffix = '/skills/poteto-mode/worker.md'
  if (!name.endsWith(suffix)) return false
  const root = name.slice(0, -suffix.length)
  if (root !== '.local/share/t3-pstack/plugin' &&
      !/^\.codex\/plugins\/cache\/t3-pstack\/t3-pstack\/[\d.]+$/.test(root) &&
      !/^\.t3\/userdata\/providers\/antigravity\/[a-f0-9]{64}\/config\/plugins\/t3-pstack$/.test(root)) return false
  return sameCheckout(realpathSync.native(file), file) && readFileSync(file).equals(readFileSync(local))
}

const shellOptions = new Set([
  'command', 'CommandLine', 'cmd', 'workdir', 'cwd', 'Cwd', 'timeout', 'description',
  'yield_time_ms', 'max_output_tokens', 'login', 'tty', 'sandbox_permissions', 'justification',
  'SafeToAutoRun', 'WaitMsBeforeAsync', 'toolSummary', 'Explanation', 'IsBackground', 'run_in_background',
  'NotificationTimeoutSeconds', 'IsDaemon',
])

function knownOptions(args) {
  return (!('toolSummary' in args) || (typeof args.toolSummary === 'string' && 'CommandLine' in args)) &&
    Object.keys(args).every(key => shellOptions.has(key)) &&
    ['command', 'CommandLine', 'cmd'].filter(key => key in args).length === 1
}

function foreground(tool, args, cmd) {
  const field = { exec_command: 'cmd', run_command: 'CommandLine', Bash: 'command',
    PowerShell: 'command', shell_command: 'command' }[tool]
  return field && args[field] === cmd && !args.tty && !args.IsBackground && !args.IsDaemon &&
    !args.run_in_background && args.sandbox_permissions !== 'require_escalated'
}

function continuityVerb(cmd, args, thread, task, assigned, tool) {
  const main = task?.kind === 'main'
  const command = cmd.replace(/^& +(?=")/, '')
  if (main && (!foreground(tool, args, cmd) || /[%;&|<>^]/.test(command))) return
  if (!/^(?:node(?:\.exe)?|"[^"]+") +(?:--no-warnings +)?"/i.test(command) ||
      /[\x00-\x1f!\u2018-\u201f]/.test(cmd) || !knownOptions(args)) return
  const [exe, ...rest] = words(command)
  if (command.startsWith('"') && !exactPath(exe, process.execPath)) return
  if (rest[0] === '--no-warnings') rest.shift()
  if (!exactPath(rest.shift(), cliPath)) return
  if (rest[0] === '--thread' && rest.splice(0, 2)[1] !== thread) return
  const [verb, ...values] = rest
  if (verb === 'require' && !main) throw Error('Only the main can require verification suites')
  if ((!task || main || task.readOnly || verificationRole(task.role)) &&
      (rest.some(value => /[%;&|<>^]/.test(value)) || cmd.includes("'"))) return
  if (!main && verb === 'worker' && (assigned?.desktop ? !values.length : [5, 6].includes(values.length))) return verb
  if (verb === 'verify' && task?.role === 'verifier' && canAttest(task, assigned) && verificationInput(values))
    return verb
  if (main || (assigned?.desktop && task?.readOnly)) {
    if (main && verb === 'audit' && auditInput(values)) return verb
    if (!main && verb === 'artifact' && artifactInput(values)) return verb
    if (verb === 'verify' && verificationInput(values, main)) return verb
    if (verb === 'read' && readInput(values)) return verb
    if (verb === 'guide' && values.length === 1 && guides.has(values[0])) return verb
  }
  if (verb === 'status' && !values.length) return verb
  if (!task || values[0] !== task.id) return
  if (main && verb === 'require') {
    targetInput(values.slice(1))
    return verb
  }
  if (verb === 'finish' && values.length === 1) return verb
  if (verb === 'attest') {
    if (!canAttest(task, assigned) || values.length !== 7) throw Error('Active verifier required')
    return verb
  }
  if (verb === 'ack' && main && values.length === 2) return verb
  if ((verb === 'save' || verb === 'park' || (!main && verb === 'handoff')) &&
      values.length >= 3 && values.length <= 5) return verb
}

function refuseUnregistered({ unknown, stale, desktop, parent, task, brief }) {
  if (unknown) throw Error('T3 cannot confirm this delegated assignment. Return to the parent')
  if (stale)
    throw Error('This Poteto assignment was cancelled or replaced. Stop and report to the parent')
  if (desktop) throw Error(`Register this delegated Poteto worker first. Run alone: ${cliCommand} worker. ` +
    `If Node is off PATH, run & ${explicitCommand} worker in PowerShell or ${explicitCommand} worker in Bash. For verification use the same CLI with guide worker.`)
  throw Error(
    'Register this delegated Poteto worker first. Run alone: ' +
      `${cliCommand} worker "${parent}" "${task.id}" "${brief?.role ?? 'ROLE'}" "short goal" "ABSOLUTE_CHECKOUT_PATH". ` +
      'Until then only native file reads and reporting work',
  )
}

export function checkDelegation(delegation) {
  if (delegation.isolation !== 'worktree') throw Error('Poteto requires isolation: "worktree" on delegate_task')
  if (delegation.target?.environmentId) throw Error('Poteto worker registration requires a local T3 assignment')
  if (!desktopRoleAllowed(delegation.role) || !delegation.clientRequestId?.trim())
    throw Error('Specify a named worker role and unique clientRequestId on delegate_task')
}

const t3Coordination = new Set([
  'task_status', 'task_cancel', 'orchestrator_capabilities', 't3_submit_output',
  't3_thread_read', 't3_thread_wait', 't3_thread_list', 't3_thread_search',
  't3_worktree_list', 't3_worktree_status', 'pull_request_list', 'pull_request_read',
  'read_issue', 'list_issues', 'ci_logs', 'list_thread_issues', 'list_thread_pull_requests',
  'watch_pull_request', 'unwatch_pull_request', 'link_pull_request', 'link_pull_requests',
  'link_issue', 'read_pull_request_guide',
])

const discovery = new Set(['ToolSearch', 'tool_search', 'list_mcp_tools'])
const mainTools = new Set([
  'web_search', 'update_plan', 'update_steps', 'TodoWrite', 'WebSearch', 'WebFetch',
  'ListMcpResourcesTool', 'ReadMcpResourceTool',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'list_resources', 'read_resource', 'view_file_outline', 'view_code_item', 'search_web', 'read_url_content',
])

const servers = ['t3-code-direct', 't3_code_direct', 't3-code', 't3_code', 't3code']

function normalize(input, delegationOnly = false) {
  let tool = input.tool_name ?? input.toolCall?.name
  let args = input.tool_input ?? input.toolCall?.args ?? {}
  if (typeof tool !== 'string' || !tool) {
    if (delegationOnly) return
    throw Error('Missing or ambiguous tool identity')
  }
  if (!delegationOnly && input.toolCall && ('tool_name' in input || 'tool_input' in input))
    throw Error('Missing or ambiguous tool identity')
  let host
  const invalid = () => { throw Error('Malformed or nested MCP call') }
  function argumentsOf(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
    if (servers.includes(host) && typeof value.toolSummary === 'string') {
      const { toolSummary, ...rest } = value
      return rest
    }
    return value
  }
  tool = tool.trim()
  if (/^call_mcp_tool$/i.test(tool)) {
    host = typeof args.ServerName === 'string' && args.ServerName.trim().toLowerCase()
    if (delegationOnly && !servers.includes(host)) return
    if (!host || typeof args.ToolName !== 'string') invalid()
    if (servers.includes(host) &&
        Object.keys(argumentsOf(args)).some(key => !['ServerName', 'ToolName', 'Arguments'].includes(key)))
      invalid()
    tool = args.ToolName.trim()
    const { Arguments = servers.includes(host) ? undefined : {} } = args
    args = typeof Arguments === 'string' ? JSON.parse(Arguments) : Arguments
  } else {
    const match = /^(?:mcp__([\w-]+?)__|([\w-]+)\.)(.+)$/i.exec(tool)
    if (match) {
      host = (match[1] ?? match[2]).toLowerCase()
      tool = match[3].trim()
    } else {
      host = servers.find(server => tool.toLowerCase().startsWith('mcp_' + server + '_'))
      if (host) tool = tool.slice(('mcp_' + host + '_').length).trim()
    }
  }
  if (!servers.includes(host)) {
    if (delegationOnly && (host || !/^delegate_task$/i.test(tool))) return
    if (host) return { host, tool, args }
  }
  args = argumentsOf(args)
  if (host && /^tool_call$/i.test(tool)) {
    const { name, arguments: inner = {}, ...extra } = args
    if (typeof name !== 'string' || Object.keys(extra).length) invalid()
    tool = name.trim()
    if (tool === 'tool_search') invalid()
    args = argumentsOf(inner)
  }
  if (host && (!/^\w+$/.test(tool) || /^(?:tool_call$|call_mcp_tool$|mcp_)/i.test(tool))) invalid()
  return { host, tool, args }
}

export function delegationInput(input) {
  if (input.toolCall && ('tool_name' in input || 'tool_input' in input)) {
    const { toolCall, ...direct } = input
    if (delegationInput(direct) || delegationInput({ toolCall })) throw Error('Ambiguous delegation')
    return
  }
  const call = normalize(input, true)
  if (call && /^delegate_task$/i.test(call.tool)) return call.args
}

function atRoot(input, root, args = {}) {
  const paths = [input.cwd, args.workdir, args.Cwd, args.cwd].filter(path => path !== undefined)
  if (!paths.length && Array.isArray(input.workspacePaths) && input.workspacePaths.length === 1)
    paths.push(input.workspacePaths[0])
  return paths.length > 0 && paths.every(path =>
    typeof path === 'string' && isAbsolute(path) && sameCheckout(realpathSync.native(path), root))
}

function mainCoordination(s, task, input, { host, tool, args }, inspect) {
  if ((host && !servers.includes(host)) || args.environmentId) return false
  if (tool === 'tool_search') return true
  if (tool === 'pull_request_merge') {
    if (!host) return false
    if (!atRoot(input, task.cwd))
      throw Error('Expected one verified workspace at the active desktop main project root')
    const key = verifyMerge(args, task, inspect)
    const action = { ...args, repository: args.repository.toLowerCase() }
    request(s, task, [task.id, task.cwd, 't3-code.pull_request_merge', action, task.gate.receipts[key]], key)
    return true
  }
  if (tool === 'delegate_task') {
    checkDelegation(args)
    return true
  }
  if (tool === 't3_thread_send') {
    if (typeof args.threadId !== 'string') return false
    const child = assignment(args.threadId)
    return child?.desktop && child.active && child.parent === s.thread &&
      child.startedAt >= task.createdAt && !!linkedCheckout({ ...child, task })
  }
  return t3Coordination.has(tool)
}

function guardMain(s, task, input, call, verb, inspect) {
  const { host, tool, args } = call
  if (verb) {
    for (const path of [input.cwd, args.workdir, args.Cwd, args.cwd]) {
      if (path !== undefined && (!isAbsolute(path) || !sameCheckout(task.cwd, realpathSync.native(path))))
        throw Error('Run from the active desktop main project root')
    }
    if (verb === 'audit') s.claim(task.id)
  } else if ((host || (!readTool.test(tool) && !discovery.has(tool) && !mainTools.has(tool))) &&
             !mainCoordination(s, task, input, call, inspect)) {
    throw Error('Poteto main is read-only outside its audit directory. Delegate production edits with ' +
      'delegate_task and isolation: "worktree". Run ' + cliCommand + ' guide dispatch alone, or use ' +
      'the same CLI with read "src/file", verify git status, verify node --test or audit plan.md "progress".')
  }
  s.admit(task.id, { write: verb === 'audit' })
}

export function guard(s, input, inspect = inspectPR, { assigned = null, nested: isNested = false } = {}) {
  const task = s.read()
  if (task?.sandbox) throw Error('Sandbox admission pending')
  if (assigned?.takeover && task?.kind !== 'main') return
  if (!task && !assigned) return
  const call = normalize(input)
  const { host, tool, args } = call
  const reply = (!host || servers.includes(host)) && tool === 't3_submit_output'
  const read = !host && readTool.test(tool)
  const desktopRoot = assigned?.desktop && linkedCheckout(assigned)
  const shell = !host && /^(?:Bash|PowerShell|exec_command|run_command|shell_command)$/i.test(tool)
  const cmd = shell ? (args.command ?? args.CommandLine ?? args.cmd) : ''
  if (shell && typeof cmd !== 'string') throw Error('Missing shell command')
  const verb = shell ? continuityVerb(cmd, args, s.thread, task, assigned, tool) : undefined
  const head = task?.readOnly && /^git switch --detach ([a-f0-9]{40})$/.exec(cmd)?.[1]
  const workerRoot = desktopRoot || (task?.kind === 'worker' && task.cwd)
  if (workerRoot && !head && (verb || desktopRoot)) {
    const allowed = verb || !task ? sameCheckout : within
    for (const path of [input.cwd, args.workdir, args.Cwd, args.cwd]) {
      if (path === undefined) continue
      if (!isAbsolute(path) || !allowed(workerRoot, realpathSync.native(path)))
        throw Error('Run from the assigned worktree root')
    }
  }
  if (!task || (task.kind === 'main' && assigned?.parent)) {
    if (reply) return
    if (assigned?.unknown || assigned?.stale) refuseUnregistered(assigned)
    if (verb === 'worker') return
    if (!assigned.desktop && read) return
    if (!host && /^(?:Read|read_file|view_file)$/i.test(tool)) {
      const paths = [args.file_path, args.filePath, args.path, args.Path, args.AbsolutePath, args.TargetFile].filter(Boolean)
      if (paths.length === 1 && workerGuide(paths[0])) return
    }
    refuseUnregistered(assigned)
  }
  if (task.kind === 'main') {
    if (isNested) throw Error('Use a separate T3 worktree worker for Poteto delegation')
    return guardMain(s, task, input, call, verb, inspect)
  }
  const revoked =
    !s.live(task) ||
    task.reason === 'handoff' ||
    (task.kind === 'worker' && (task.thread !== s.thread || !matchesAssignment(assigned, task)))
  if (['status', 'finish'].includes(verb) ||
      (!revoked && ['save', 'park', 'handoff', 'worker', 'guide', 'read', 'artifact', 'verify'].includes(verb))) {
    if (!revoked && !isNested) s.admit(task.id)
    return
  }
  if (revoked) {
    if (reply) return
    throw Error('Worker revoked or awaiting acknowledgement')
  }
  const verifier = task.kind === 'worker' && verificationRole(task.role)
  if (head && desktopRoot && canAttest(task, assigned) && knownOptions(args) && foreground(tool, args, cmd)) {
    const targets = Object.values(assigned.task.gate?.targets ?? {})
    if (targets.some(target => Object.values(target.runs ?? {}).some(run => run.verifier === task.id)))
      throw Error('Recorded runs pin this verifier to its commit. Request a new verifier for another head.')
    if (!atRoot(input, desktopRoot, args) || !targets.some(target => target.head === head))
      throw Error('Switch only to a required head from the assigned worktree root')
    if (/^core\.hookspath$/im.test(git(desktopRoot, ['config', '--list', '--name-only'])))
      throw Error('Cannot switch with core.hooksPath configured')
    if (git(desktopRoot, ['status', '--porcelain', '-uall', '--ignored']))
      throw Error('Switch only from a clean assigned worktree')
    s.admit(task.id)
    return
  }
  const inspection = read || (!host && discovery.has(tool)) || reply || verb === 'attest' ||
    (!verifier && !task.readOnly && (tool === 'web_search' || (shell && inspects(words(cmd)))))
  if ((task.readOnly || verifier) && !inspection)
    throw Error(`This worker is read-only. Use native reads and reporting. Registered desktop verifiers can run ${cliCommand} guide worker or ${cliCommand} read "src/file" alone. Use the installed Windows Worker Sandbox via the same CLI with verify git diff, verify node --test or artifact report.txt "result".`)
  if (task.kind === 'worker' && !task.readOnly && !s.canWrite(task))
    throw Error('Stale checkout generation. Return to the parent')
  if (/^(?:Agent|Task|spawn_agent|delegate_task|t3_thread_launch|create_threads|schedule_task|run_scheduled_task_now)$/i.test(tool))
    throw Error('Return delegation to the Poteto parent')
  const write = !inspection && !verb && !coordination.test(tool)
  const cwd = resolve(args.workdir ?? args.Cwd ?? input.cwd ?? process.cwd())
  if (write || (task.kind === 'worker' && !read && !verb))
    for (const path of targets(tool, args, shell, cwd).map(realTarget)) {
      if (task.kind === 'worker' && !within(task.cwd, path))
        throw Error('Worker target is outside the assigned checkout')
      if (write) s.assertFree(path)
    }
  if (write) s.claim(task.id)
  protect(tool, args, cmd)
  if (!isNested) s.admit(task.id, { write })
}

export function protectSandboxCommand(command) {
  if (destructive.test(command) || /\bgit(?:\.exe)?\b.*\b(?:worktree|push|gc|maintenance|pack-refs)\b/i.test(command) ||
      /\bpr\s+merge\b/i.test(command)) throw Error('Refer this operation to the parent for approval')
}

function protect(tool, args, cmd) {
  if (/(?:^|[._])(?:merge_pull_request|pull_request_merge|force_push|worktree_remove)(?:_|$)/i.test(tool))
    throw Error('Use the guarded Git or merge command')
  const push = /\bgit(?:\.exe)?\b[^\r\n;|&]*\bpush\b/i.test(cmd)
  if (push) assertLease(cmd)
  const force = push && /--(?:force|mirror|delete|prune)|(?:^|\s)-[a-z]*[fd]|\s["']?[+:]/i.test(cmd)
  if (/\b(?:gh|origin)(?:\.exe)?\b[^\n;|&]*\bpr\s+merge\b/i.test(cmd))
    throw Error('Only the parent may request a guarded T3 merge')
  const patchDelete =
    tool === 'apply_patch' && /^\*\*\* Delete File:/m.test(args.command ?? args.patch ?? '')
  if (force || /\bworktree\s+(?:remove|prune)\b/i.test(cmd) || patchDelete || destructive.test(cmd) || changedTool.test(tool))
    throw Error('Blocked worker operation. Report it to the parent.')
}
