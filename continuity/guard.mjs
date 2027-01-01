import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sameCheckout, within } from './store.mjs'
import { desktopProject, desktopRoleAllowed, verificationRole } from './t3.mjs'
import { needsPick, unpicked } from './homes.mjs'
import { guides, matchesAssignment, readInput } from './continuity.mjs'
import { production, realTarget, shellTool, writes } from './writes.mjs'
import { assertCleanWorktree, assertLease, assertRemoteKept } from './git-checks.mjs'

const readTool = /^(?:Read|Glob|Grep|read_file|list_dir|grep_search|find_by_name|view_file)$/i
const nativeDelegation = /^(?:Agent|Task|spawn_agent|invoke_subagent|run_workflow|swarm)$/i

export const modules = [
  'route.mjs',
  'store.mjs',
  't3.mjs',
  'usage.mjs',
  'continuity.mjs',
  'pretool.mjs',
  'guard.mjs',
  'writes.mjs',
  'shell-commands.mjs',
  'homes.mjs',
  'landing.mjs',
  'git-checks.mjs',
]
const hooks = dirname(fileURLToPath(import.meta.url))
const plugin = basename(hooks) === 'hooks' ? dirname(hooks) : hooks

// One word that Bash, PowerShell and cmd all read as literal text. Quotes may hold prose, but no
// expansion, no early closing quote (including PowerShell's curly ones) and no line break.
const word = String.raw`"[^"$\x60\r\n\u201c-\u201e]*(?<!\\)"|'[^'"$\x60;&|<>()\r\n\u2018-\u201e]*'|[\w.:/\\=+%,-]+`
const oneCommand = new RegExp(`^(?:${word})(?: +(?:${word}))*$`)

function words(command) {
  const text = command.trim()
  if (!oneCommand.test(text) || /%[a-z_][^%]*%/i.test(text)) return []
  return text.match(new RegExp(word, 'g')).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'))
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
  'command', 'CommandLine', 'cmd', 'workdir', 'Cwd', 'cwd', 'timeout', 'description',
  'yield_time_ms', 'max_output_tokens', 'login', 'tty', 'sandbox_permissions', 'justification',
  'NotificationTimeoutSeconds', 'SafeToAutoRun', 'WaitMsBeforeAsync', 'toolSummary', 'Explanation', 'IsDaemon', 'IsBackground', 'run_in_background',
])

function continuityVerb(cmd, args, thread, task, assigned) {
  const command = cmd.replace(/^& +(?=")/, '')
  if (!/^(?:node(?:\.exe)?|"[^"]+") +(?:--no-warnings +)?"/i.test(command) ||
      /[\x00-\x1f!\u2018-\u201f]/.test(cmd) ||
      ('toolSummary' in args && (typeof args.toolSummary !== 'string' || !('CommandLine' in args))) ||
      Object.keys(args).some(key => !shellOptions.has(key)) ||
      ['command', 'CommandLine', 'cmd'].filter(key => key in args).length !== 1) return
  const [exe, ...rest] = words(command)
  if (command.startsWith('"') && !exactPath(exe, process.execPath)) return
  if (rest[0] === '--no-warnings') rest.shift()
  if (!exactPath(rest.shift(), cliPath)) return
  if (rest[0] === '--thread' && rest.splice(0, 2)[1] !== thread) return
  const [verb, ...values] = rest
  if ((!task || task.readOnly || verificationRole(task.role)) &&
      (rest.some(value => /[%;&|<>^]/.test(value)) || cmd.includes("'"))) return
  if (verb === 'worker' && (assigned?.desktop ? !values.length : [5, 6].includes(values.length))) return verb
  if (assigned?.desktop && verificationRole(task?.role)) {
    if (verb === 'read' && readInput(values)) return verb
    if (verb === 'guide' && values.length === 1 && guides.has(values[0])) return verb
  }
  if (verb === 'route' && (!values.length || (values.length === 2 && values.every(v => /^[a-z]+$/.test(v))))) return verb
  if (verb === 'status' && !values.length) return verb
  if (verb === 'source' && task?.kind === 'main') return verb
  if (!task || values[0] !== task.id) return
  if (verb === 'finish' && values.length === 1) return verb
  if (verb === 'ack' && task.kind === 'main' && values.length === 3) return verb
  if (['save', 'park', 'handoff'].includes(verb) && values.length >= 3 && values.length <= 5) return verb
}

const t3Server = /^t3[-_]code(?:[-_]direct)?$/i
const t3Prefix = /^(?:mcp(__?)t3[-_]code(?:[-_]direct)?\1|t3[-_]code(?:[-_]direct)?\.)/i
const proxyKeys = new Set(['name', 'arguments', 'toolSummary'])
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseLegacyArgs(value) {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  if (parsed === undefined || parsed === null) return {}
  if (!isObject(parsed)) throw Error('Malformed tool arguments')
  return parsed
}

function stripT3(raw) {
  const bare = raw.replace(t3Prefix, '')
  if (bare !== raw) return bare ? bare.toLowerCase() : null
  return /^[a-z0-9_]+$/i.test(raw) && !/^mcp_/i.test(raw) ? raw.toLowerCase() : null
}

function resolveTool(tool, args = {}) {
  if (typeof tool !== 'string' || !tool) return { names: [], t3Name: null, args: {} }
  const names = [tool]
  let name = tool, input = args, t3 = true, wrapped = false
  if (/^call_mcp_tool$/i.test(name)) {
    const server = input?.ServerName ?? input?.serverName ?? input?.server_name
    const inner = input?.ToolName ?? input?.toolName ?? input?.tool_name
    t3 = !server || (typeof server === 'string' && t3Server.test(server))
    if (typeof inner !== 'string' || !inner) return { names, t3Name: null, args: {} }
    name = inner
    names.push(name)
    wrapped = true
  }
  let t3Name = t3 ? stripT3(name) : null
  if (wrapped && (t3Name === 'delegate_task' || t3Name === 'tool_call'))
    input = parseLegacyArgs(input?.Arguments ?? input?.arguments ?? input?.args)
  if (t3Name === 'tool_call') {
    const next = isObject(input) && typeof input.name === 'string' ? input.name.trim() : ''
    const target = next ? stripT3(next) : null
    if (!next || Object.keys(input).some(key => !proxyKeys.has(key)) ||
        target === 'tool_call' || target === 'tool_search' ||
        (input.arguments !== undefined && !isObject(input.arguments)))
      throw Error('Malformed tool arguments')
    names.push(next)
    t3Name = target
    input = input.arguments ?? {}
  }
  if (t3Name === 'delegate_task' && !isObject(input)) throw Error('Malformed tool arguments')
  return { names, t3Name, args: input }
}

export function delegationInput(tool, args) {
  const resolved = resolveTool(tool, args)
  if (resolved.t3Name === 'delegate_task') return resolved.args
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

// Poteto checks all roles before dispatch. Ordinary desktop chats pass their thread here for implementers.
export function checkDelegation(delegation, thread) {
  if (delegation.target?.environmentId) throw Error('Poteto worker registration requires a local T3 assignment')
  if (!desktopRoleAllowed(delegation.role) || !delegation.clientRequestId?.trim())
    throw Error('Specify a named worker role and unique clientRequestId on delegate_task')
  if (delegation.role === 'implementation' && thread) requirePick(desktopProject(thread, undefined, true), thread)
}

function requirePick(project, thread) {
  if (needsPick(project, thread)) throw Error(unpicked + ' The CLI is ' + cliCommand +
    `. If Node is off PATH, run & ${explicitCommand} source in PowerShell or ${explicitCommand} source in Bash.`)
}

const gateMessage = 'Use the landing commands. Do not edit landing records, hooks or core.hooksPath.'

function sharedGitDir(project) {
  const pointer = join(project, '.git')
  let common = pointer
  if (statSync(pointer, { throwIfNoEntry: false })?.isFile()) {
    const admin = resolve(project, readFileSync(pointer, 'utf8').trim().replace(/^gitdir: /, ''))
    const file = join(admin, 'commondir')
    common = existsSync(file) ? resolve(admin, readFileSync(file, 'utf8').trim()) : admin
  }
  return common
}

function checkScript(project, file, writes) {
  const stat = statSync(file, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) return false
  const path = realTarget(file)
  if (!stat && !writes.some(target => sameCheckout(realTarget(target), path))) return false
  if (within(plugin, path) || within(join(sharedGitDir(project), 'pstack'), path)) return true
  const git = spawnSync('git', ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', basename(path)], {
    cwd: dirname(path), windowsHide: true, stdio: 'ignore', timeout: 2000,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  })
  if (git.status !== 0)
    throw Error('The main chat cannot run an untracked script at ' + path + '. Give the probe or edit to a worker.')
  return true
}

function protectedFolders(project, home) {
  const common = sharedGitDir(project)
  const folders = [join(common, 'hooks'), join(common, 'pstack')]
  const config = join(common, 'pstack/config.json')
  if (existsSync(config)) {
    const { previousHooksPath } = JSON.parse(readFileSync(config, 'utf8'))
    if (previousHooksPath) for (const root of [project, home]) folders.push(resolve(root, previousHooksPath))
  }
  return folders.map(realTarget)
}

export function userOnly(input) {
  const args = input.tool_input ?? input.toolCall?.args ?? {}
  const cmd = args.command ?? args.CommandLine ?? args.cmd
  if (typeof cmd === 'string' && /landing\.mjs\s+(?:override|release)\b/i.test(cmd.replace(/["'`]/g, '')))
    throw Error('Only the user may run override or release, in their own terminal.')
}

export function guard(s, input, { assigned = null, nested: isNested = false } = {}) {
  const task = s.read()
  if (assigned?.takeover && task?.kind !== 'main') return
  if (!task && !assigned) return
  const tool = input.tool_name ?? input.toolCall?.name
  const args = input.tool_input ?? input.toolCall?.args ?? {}
  if (typeof tool !== 'string' || !tool || (input.toolCall && (input.tool_name || input.tool_input)))
    throw Error('Missing or ambiguous tool identity')
  if (assigned?.desktop && assigned.stale) throw Error('Inactive or unverified T3 worker assignment')
  const shell = shellTool.test(tool)
  const cmd = shell ? (args.command ?? args.CommandLine ?? args.cmd) : ''
  if (shell && typeof cmd !== 'string') throw Error('Missing shell command')
  if (shell) userOnly(input)
  const verb = shell ? continuityVerb(cmd, args, s.thread, task, assigned) : undefined
  if (!assigned?.desktop && task?.kind === 'worker' && verb) {
    for (const path of [input.cwd, args.workdir, args.Cwd, args.cwd]) {
      if (path !== undefined && (!isAbsolute(path) || !sameCheckout(task.cwd, realpathSync.native(path))))
        throw Error('Run from the assigned worktree root')
    }
  }
  const isReply = stripT3(tool) === 't3_submit_output'
  if (!task || (task.kind === 'main' && assigned?.parent)) {
    if (isReply) return
    if (assigned?.unknown || assigned?.stale) refuseUnregistered(assigned)
    if (verb === 'worker') return
    if (!assigned.desktop && readTool.test(tool)) return
    if (/^(?:Read|read_file|view_file)$/i.test(tool)) {
      const paths = [args.file_path, args.filePath, args.path, args.Path, args.AbsolutePath, args.TargetFile].filter(Boolean)
      if (paths.length === 1 && workerGuide(paths[0])) return
    }
    refuseUnregistered(assigned)
  }
  const revoked =
    !s.live(task) ||
    task.reason === 'handoff' ||
    (task.kind === 'worker' && (task.thread !== s.thread || !matchesAssignment(assigned, task)))
  if (verb === 'route' && (task.kind !== 'main' || isNested)) throw Error('Only the main chat can route work')
  if (['status', 'finish'].includes(verb) ||
      (!revoked && ['save', 'park', 'handoff', 'worker', 'source', 'route', 'guide', 'read'].includes(verb))) {
    if (!revoked && !isNested) s.admit(task.id)
    return
  }
  if (revoked) {
    if (isReply) return
    throw Error('Worker revoked or awaiting acknowledgement')
  }
  const project = assigned?.project ?? assigned?.task?.cwd ?? task.cwd
  const cwd = resolve(input.cwd ?? assigned?.task?.cwd ?? task.cwd, args.workdir ?? args.Cwd ?? args.cwd ?? '.')
  // Quotes around a word change nothing for the shell.
  const plain = cmd.replace(/["'`]/g, '')
  if (/\bGIT_CONFIG_\w+|core\.hooksPath\b|landing\.mjs\s+(?:gate|install)\b/i.test(plain) &&
      !/^git config (?:--get |get )?core\.hooksPath$/i.test(cmd.trim())) throw Error(gateMessage)
  if (task.kind === 'worker' && /landing\.mjs\s+(?:layout|land)\b/i.test(plain)) throw Error('Only the main chat lands branches or changes the project layout. Report to it instead')
  const inspect = task.kind === 'main' ? (file, paths) => checkScript(project, file, paths) : undefined
  const targets = writes(tool, args, cmd, cwd, task.kind === 'worker', inspect).map(realTarget)
  const resolved = resolveTool(tool, args)
  const delegation = resolved.t3Name === 'delegate_task' ? resolved.args : undefined
  if (task.kind === 'main' && (targets.length || delegation || nativeDelegation.test(tool) || /landing\.mjs\s+(check|show|land|ready|verdict|decide|layout)\b/i.test(plain)))
    requirePick(project, s.thread)
  if (targets.length) {
    const folders = protectedFolders(project, task.cwd)
    if (targets.some(path => folders.some(folder => within(folder, path)))) throw Error(gateMessage)
  }
  if (!assigned?.desktop && (task.readOnly || (task.kind === 'worker' && verificationRole(task.role))) &&
      !readTool.test(tool) && !isReply)
    throw Error('This worker is read-only. Use native reads and reporting.')
  if (task.kind === 'worker' && (nativeDelegation.test(tool) || /^call_mcp_tool$/i.test(tool) || resolved.names.some(name => /(?:^|[._])t3_thread_launch$/i.test(name))))
    throw Error('Return delegation to the Poteto parent')
  if (delegation) {
    if (isNested || task.kind !== 'main') throw Error('Return delegation to the Poteto parent')
    checkDelegation(delegation)
  }
  for (const path of targets) {
    if (task.kind === 'worker') {
      if (!within(task.cwd, path) && (!shell || within(project, path) || production(path))) {
        const folder = assigned.desktop ? 'home and working folder' : 'assigned checkout'
        throw Error('Worker target is outside your ' + folder + '. Write in ' + task.cwd)
      }
    } else if (!within(realTarget(join(task.cwd, '.audit/poteto')), path) && production(path)) {
      throw Error('You are the orchestrator. This writes production code at ' + path +
        '. Doing it yourself spends the context window you need for planning, review and recovery. ' +
        'Delegate with delegate_task role "implementation". The worker gets its own worktree. ' +
        'Keep your notes in .audit/poteto/' + task.id + '/.')
    }
  }
  protect(s, task, tool, cmd, resolved.names)
  if (!isNested) s.admit(task.id)
}

function protect(s, task, tool, cmd, names) {
  if (/(?:^|_)(?:force_push|worktree_remove)(?:_|$)/i.test(tool))
    throw Error('Use the guarded Git command')
  if (names.some(name => /(?:^|[_.])delete_(?:repo|repository|branch|release)$/i.test(name)))
    throw Error('This deletes part of the remote repository. Ask the user to do it themselves')
  assertRemoteKept(cmd)
  const push = /\bgit(?:\.exe)?\b[^\r\n;|&]*\bpush\b/i.test(cmd)
  if (push) assertLease(cmd)
  if (push && /\bpush\b.*--force-with-lease/.test(cmd)) {
    const match =
      /^git push --force-with-lease=refs\/heads\/([\w./-]+):[a-f0-9]+ origin (?:HEAD|[a-f0-9]{40,64}):refs\/heads\/([\w./-]+)$/.exec(
        cmd,
      )
    if (!match || match[1] !== match[2])
      throw Error(
        'Use git push --force-with-lease=refs/heads/BRANCH:SHA origin HEAD:refs/heads/BRANCH with matching branches',
      )
  }
  if (/\bworktree\s+remove\b/i.test(cmd)) {
    const target = /^git worktree remove "([^"]+)"$/.exec(cmd)?.[1]
    if (!target || !isAbsolute(target))
      throw Error('Use git worktree remove "ABSOLUTE_PATH" without force')
    if (s.inUse(realpathSync.native(target))) throw Error('Worktree is in use by a Poteto task')
    assertCleanWorktree(task.cwd, target)
  }
  if (/\bworktree\s+prune\b/i.test(cmd)) throw Error('Bulk worktree pruning is disabled')
}
