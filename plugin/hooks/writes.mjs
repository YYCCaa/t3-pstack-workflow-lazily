import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { commands } from './shell-commands.mjs'

export function realTarget(path) {
  let ancestor = path
  for (;;) {
    try {
      return realpathSync.native(ancestor) + path.slice(ancestor.length)
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code) || dirname(ancestor) === ancestor) throw error
      ancestor = dirname(ancestor)
    }
  }
}

export function production(path) {
  for (let dir = path; ; dir = dirname(dir)) {
    const git = statSync(join(dir, '.git'), { throwIfNoEntry: false })
    if (git?.isFile()) return true
    if (git?.isDirectory()) {
      const check = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 2000,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
      })
      return check.stdout?.trim() !== 'false'
    }
    if (dirname(dir) === dir) return false
  }
}

const fileEdit = /^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|write_file|(?:multi_)?replace_file_content|write_to_file)$/i
export const shellTool = /^(?:Bash|PowerShell|exec_command|run_command|shell_command)$/i

export function writes(tool, args, cmd, cwd, worker, checkScript) {
  if (shellTool.test(tool)) {
    const shell = args.shell || tool
    const dialect = /bash|\bsh\b/i.test(shell) ? 'bash' : /\bcmd\b/i.test(shell) ? 'cmd' :
      /powershell|pwsh/i.test(shell) || process.platform === 'win32' ? 'powershell' : 'bash'
    return shellWrites(cmd, resolve(cwd), worker, dialect, checkScript)
  }
  if (tool === 'apply_patch') {
    const patch = typeof args === 'string' ? args : args.command ?? args.patch ?? args.input
    const headers = /^\*\*\* (?:Add File|Update File|Delete File|Move to):([^\r\n]*)/gm
    const edits = typeof patch === 'string' ? [...patch.matchAll(headers)].map((m) => m[1].trim()) : []
    if (!edits.length || edits.includes('')) throw Error('Missing patch target path')
    return edits.map(path => resolve(cwd, path))
  }
  if (!fileEdit.test(tool)) return []
  const files = [args.Path, args.file_path, args.filePath, args.path, args.notebook_path, args.TargetFile, args.AbsolutePath]
    .filter(path => typeof path === 'string' && path.trim())
  if (!files.length) throw Error('Missing worker target path')
  return files.map(path => resolve(cwd, path))
}

// Inspect literal Codex calls without executing provider-supplied JavaScript.
export function codexCalls(input) {
  if (process.platform === 'win32' && /^bash$/i.test(input.tool_name) && !input.tool_input?.shell)
    return [{ ...input, tool_name: 'PowerShell' }]
  if (!/^(?:functions\.)?exec$/.test(input.tool_name)) return [input]
  const args = input.tool_input
  const source = typeof args === 'string' ? args : args?.code ?? args?.input ?? args?.command
  if (typeof source !== 'string') return [input]
  const calls = []
  const literal = /(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/y
  const value = index => {
    if (source.startsWith('String.raw', index)) {
      literal.lastIndex = index + 'String.raw'.length
      return literal.exec(source)?.[2]
    }
    literal.lastIndex = index
    return literal.exec(source)?.[2].replace(/\\([\\'"`nrt])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t' })[ch] ?? ch)
  }
  for (const match of source.matchAll(/\btools\.(exec_command|apply_patch)\(\s*/g)) {
    const index = match.index + match[0].length
    if (match[1] === 'apply_patch') {
      calls.push({ tool_name: 'apply_patch', tool_input: { patch: value(index) ?? source.slice(index) } })
    } else {
      const tool_input = {}
      const fields = /[,{]\s*["']?(cmd|workdir|shell)["']?\s*:\s*/g
      fields.lastIndex = index
      for (let m; (m = fields.exec(source)) && !source.slice(index, m.index).includes('})');) {
        tool_input[m[1]] = value(fields.lastIndex)
        if (literal.lastIndex) fields.lastIndex = literal.lastIndex
      }
      if (tool_input.cmd !== undefined) calls.push({ tool_name: 'exec_command', tool_input })
    }
  }
  return calls.length ? calls.map(call => ({ ...input, ...call })) : [input]
}

const formatter = /^(?:prettier|eslint|biome|stylelint|dprint|gofmt|ruff|oxlint|clang-format)$/
const gitWrite = /^(?:add|commit|apply|am|checkout|switch|restore|reset|merge|rebase|cherry-pick|revert|stash|pull|rm|mv|update-index|checkout-index)$/

const pathFlags = ['path', 'literalpath']
const filters = ['filter', 'include', 'exclude', 'credential']
const commonValues = [
  'erroraction', 'ea', 'warningaction', 'wa', 'informationaction', 'infa', 'progressaction', 'proga',
  'errorvariable', 'ev', 'warningvariable', 'wv', 'informationvariable', 'iv',
  'outvariable', 'ov', 'outbuffer', 'ob', 'pipelinevariable', 'pv',
]
const families = [
  { names: 'cd chdir set-location sl pushd push-location', targets: pathFlags, values: ['stackname'], position: 0, cd: true },
  { names: 'new-item ni', targets: ['path'], values: ['itemtype', 'type', 'name', 'value', 'credential'], position: 0 },
  { names: 'set-content sc add-content ac set-item si clear-content clc clear-item cli',
    targets: pathFlags, values: [...filters, 'value', 'encoding', 'stream'], position: 0 },
  { names: 'out-file tee-object', targets: ['filepath', 'literalpath'], values: ['inputobject', 'encoding', 'width'], position: 0 },
  { names: 'export-csv export-clixml', targets: pathFlags, values: ['inputobject', 'encoding', 'delimiter', 'depth', 'usequotes'], position: 0 },
  { names: 'cp copy copy-item cpi', targets: ['destination'], values: [...pathFlags, ...filters, 'tosession', 'fromsession'], position: -1 },
  { names: 'mv move move-item mi ren rename rename-item rni', targets: ['destination', 'newname'],
    values: [...pathFlags, ...filters], position: -1, move: true },
  { names: 'rm rmdir rd del erase remove-item ri', targets: pathFlags, values: [...filters, 'stream'], position: 'all' },
  { names: 'mkdir md', targets: pathFlags, values: ['itemtype', 'type', 'm', '-mode'], position: 'all' },
  { names: 'touch truncate', values: ['d', 'r', 't', 's', '-size', '-reference', '-date'], position: 'all', native: true },
  { names: 'chmod chown', values: ['-reference'], position: -1, native: true },
  { names: 'unlink tee', position: 'all' },
  { names: 'curl', targets: ['o', '-output'], values: ['H', '-header', 'd', '-data', 'X', '-request', 'u', '-user'], native: true },
  { names: 'invoke-webrequest iwr', targets: ['outfile'], values: ['uri', 'method', 'headers', 'body', 'infile', 'credential'] },
  { names: 'patch', targets: ['o', '-output'], values: ['d', '-directory', 'p', '-strip', 'i', '-input'], position: 0, native: true },
]
const commandsByName = new Map(families.flatMap(spec => spec.names.split(' ').map(name => [name, spec])))

function fileOperands(spec, args, powershell) {
  const { targets = [], values = [], position } = spec
  const options = [...targets, ...values]
  const named = new Map(), files = [], operands = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') { operands.push(...args.slice(i + 1)); break }
    if (/^\/[qsyf]$/i.test(arg) || (spec.cd && /^\/d$/i.test(arg))) continue
    if (!arg.startsWith('-')) { operands.push(arg); continue }
    const match = /^-([^:=]+)(?:[:=](.*))?$/.exec(arg)
    if (!match) continue
    let flag = match[1]
    if (powershell) {
      flag = flag.toLowerCase()
      if (commonValues.includes(flag)) {
        if (match[2] === undefined) i++
        continue
      }
      if (!options.includes(flag)) {
        const matches = options.filter(name => name.startsWith(flag))
        if (matches.length !== 1) continue
        flag = matches[0]
      }
    }
    if (!options.includes(flag)) continue
    const value = match[2] ?? args[++i]
    named.set(flag, value)
    if (targets.includes(flag)) files.push(value)
  }
  if (!files.length && position !== undefined) {
    if (position === 'all') files.push(...(operands.length ? operands : [undefined]))
    else files.push(operands.at(position))
  }
  if (named.has('name')) return [join(files[0] || '.', named.get('name') || '.')]
  if (spec.move) files.push(named.get('literalpath') ?? named.get('path') ?? operands[0])
  if (spec.names === 'curl') return files.filter(file => file !== '-')
  if (spec.names === 'patch') {
    if (args.includes('--dry-run')) return []
    const dir = named.get('d') ?? named.get('-directory')
    if (dir) return [join(dir, files[0] || '.')]
  }
  return files
}

function shellPath(cwd, file, dialect) {
  if (!file) return cwd
  file = file.replace(/^~(?=[\\/]|$)/, () => dialect === 'bash' ? process.env.HOME || homedir() : homedir())
    .replace(/^\$(?:\{([\w:]+)\}|([\w:]+))(?=[\\/]|$)/, (token, braced, plain) => {
      const name = (braced ?? plain).toUpperCase()
      if (name === 'HOME') return process.env.HOME || homedir()
      if (name === 'TMPDIR') return process.env.TMPDIR || tmpdir()
      if (/^(?:TMP|TEMP|ENV:(?:TEMP|TMP|USERPROFILE))$/.test(name))
        return process.env[name.replace(/^ENV:/, '')] || token
      return token
    })
  if (/[$\x60%*?]/.test(file)) return cwd
  if (dialect === 'bash' && process.platform === 'win32')
    file = file.replace(/^\/([a-z])\//i, (_, drive) => drive.toUpperCase() + ':/')
  return resolve(cwd, file)
}

function formatFiles(exe, args) {
  if (/^(?:npx|yarn|bunx)$/.test(exe) || (exe === 'pnpm' && /^(exec|dlx)$/.test(args[0])) ||
      (exe === 'uv' && args[0] === 'run') || (/^(python[\d.]*|py)$/.test(exe) && args[0] === '-m')) {
    if (/^(?:pnpm|uv|python[\d.]*|py)$/.test(exe)) args.shift()
    while (args[0]?.startsWith('-')) args.shift()
    exe = args.shift()
  }
  if (args.some(arg => /^(--version|--help|-h|--check)$/.test(arg))) return []
  if (formatter.test(exe) && args.some(a => /^(?:--write|--fix|--fix-only|-w|-i)$/.test(a)) ||
      /^(?:black|rustfmt)$/.test(exe) ||
      /^(?:cargo|go|deno|ruff|dotnet)$/.test(exe) && /^(?:fmt|format)$/.test(args[0])) {
    return [args.filter(a => !a.startsWith('-')).at(-1)]
  }
  return []
}

function scriptWrites(code, add) {
  const api = /(?:\b(?:writeFile|appendFile|mkdir|unlink|rm|createWriteStream)(?:Sync)?|\bFile\.(?:write|binwrite|delete)|::(?:Write\w*|Append\w*|Delete|CreateDirectory)|\bopen(?=\([^)]*,\s*['"][wax+]))\s*\(\s*(?:['"]([^'"]+)['"])?/gi
  for (const m of code.matchAll(api)) add(m[1])
  if (/\.(?:write_text|write_bytes|unlink|mkdir)\s*\(/.test(code))
    add(/\bPath\(['"]([^'"]+)/.exec(code)?.[1])
}

function inPlaceFiles(exe, args) {
  const files = []
  const perl = exe === 'perl'
  const edit = perl ? /^-(?:[anplwWT]|0[0-7]{0,3}(?![0-7]))*i/ : /^(?:-[bcnErsuz]*i|--in-place(?:=|$))/
  const program = perl ? /^-[eE]/ : /^(?:-[ef]|--(?:expression|file)(?:=|$))/
  let script = false, inplace = false, options = true
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (options && arg === '--') options = false
    else if (options && edit.test(arg)) inplace = true
    else if (options && perl && arg === '-I') i++
    else if (options && program.test(arg)) {
      script = true
      if (arg.length === 2 || arg === '--expression' || arg === '--file') i++
    }
    else if (!options || !arg.startsWith('-')) {
      if (script) files.push(arg)
      script = true
      if (perl) options = false
    }
  }
  if (!inplace) return []
  return files.length ? files : [undefined]
}

const wrappers = new Map([
  ['env', ['-u', '--unset']], ['timeout', ['-s', '-k', '--signal', '--kill-after']],
  ['time', ['-f', '-o']], ['nice', ['-n', '--adjustment']], ['sudo', ['-u', '-g', '--user', '--group']],
  ['exec', ['-a']], ['xargs', ['-a', '-d', '-I', '-L', '-n', '-P', '-s']],
  ['nohup', []], ['command', []], ['call', []], ['start-process', []],
])

function scriptFiles(first, exe, args, inputFile, check) {
  if (/\.(?:[cm]?[jt]s|pyw?|rb|pl|ps1|bat|cmd|vbs|(?:ba|da|z|k)?sh)$/i.test(first) ||
      (/[\\/]/.test(first) && !/\.(?:exe|com)$/i.test(first))) check(first)
  if (exe === '.' || exe === 'source') return check(args[0])
  if (exe === 'cmd') {
    const i = args.findIndex(arg => /^\/[ck]$/i.test(arg))
    if (i >= 0 && /\.(?:cmd|bat)$/i.test(args[i + 1])) check(args[i + 1])
    return
  }
  if (/^(?:invoke-expression|iex)$/.test(exe)) return check(inputFile)
  if (!/^(?:node(?:js)?|python[\d.]*|py|ruby|perl|php|pwsh|powershell|(?:ba|da|z|k)?sh|bun|deno)$/.test(exe)) return
  const tests = /^node(?:js)?$/.test(exe) && args.includes('--test')
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '-') return check(inputFile)
    if (/^(?:-c|--eval|--print|-command|-lc|-encodedcommand)$/i.test(arg)) return
    if (/^-(?:e|p)$/.test(arg) && /^(?:node(?:js)?|ruby|perl|bun|deno)$/.test(exe)) return
    if (arg === '--' || /^-f(?:ile)?$/i.test(arg)) return check(args[i + 1])
    if (/^(?:-r|--require|--import|--loader|--experimental-loader)(?:=|$)/.test(arg)) {
      check(arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i])
    } else if (arg === '-m' && /^(?:python[\d.]*|py)$/.test(exe)) {
      const name = args[i + 1]?.replaceAll('.', '/')
      if (name) {
        check(name + '.py')
        check(name + '/__main__.py')
      }
      return
    } else if (arg === '-X' || arg === '-W' ||
        /^(?:-executionpolicy|-ep|-workingdirectory|-inputformat|-outputformat|--input-type|--conditions)$/i.test(arg)) i++
    else if (arg === 'run' && /^(?:bun|deno)$/.test(exe)) continue
    else if (!arg.startsWith('-')) {
      check(arg)
      // The word after an unfamiliar flag could be its value or the script.
      if (!tests && !/^-[^=]+$/.test(args[i - 1])) return
    }
  }
  check(inputFile)
}

function shellWrites(command, cwd, worker, dialect, checkScript, paths = []) {
  const powershell = dialect === 'powershell'
  let variables = new Map()
  const key = name => powershell ? name.toLowerCase() : name
  const lookup = name => variables.get(key(name))
  const path = file => shellPath(cwd, file, dialect)
  const add = file => {
    if (!/^(?:nul|\/dev\/null|\$null)$/i.test(file)) paths.push(path(file))
  }
  function inspect(words, input, inputFile) {
    let start = 0
    while (/^(?:do|then|else|!)$/.test(words[start])) start++
    for (;;) {
      while (/^[a-z_]\w*=/i.test(words[start])) start++
      const wrapper = words[start]?.split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase()
      const values = wrappers.get(wrapper)
      if (!values) break
      start++
      while (words[start]?.startsWith('-')) {
        const flag = words[start++]
        if (flag === '--') break
        if (values.includes(flag)) start++
      }
      if (wrapper === 'timeout') start++
    }
    const [first, ...args] = words.slice(start)
    if (!first) return
    const exe = first.split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '').toLowerCase()
    if (checkScript) scriptFiles(first, exe, args, inputFile, file => {
      if (file) checkScript(/^file:\/\//i.test(file) ? fileURLToPath(file) : path(file), paths)
    })
    const option = pattern => {
      const i = args.findIndex(arg => pattern.test(arg))
      if (i >= 0) return args[i + 1]
    }
    const spec = commandsByName.get(exe)
    const stdin = args.find(arg => !arg.startsWith('-') || arg === '-') ?? '-'
    if (/^(?:invoke-expression|iex)$/.test(exe)) {
      shellWrites(args[0] ?? input ?? '', cwd, worker, 'powershell', checkScript, paths)
    } else if (/^(?:cmd|pwsh|powershell|bash|sh)$/.test(exe)) {
      const shell = /^(?:pwsh|powershell)$/.test(exe) ? 'powershell' : exe === 'cmd' ? 'cmd' : 'bash'
      const i = args.findIndex(arg => /^[-/](?:c|command|lc)$/i.test(arg))
      const inner = i >= 0 && args[i + 1] !== '-' ? args.slice(i + 1).join(' ') : stdin === '-' && input
      if (inner) shellWrites(inner, cwd, worker, shell, checkScript, paths)
    } else if (spec) {
      const ps = exe.includes('-') || (dialect === 'powershell' && !spec.native)
      const files = fileOperands(spec, args, ps)
      if (spec.cd) cwd = path(files[0])
      else files.forEach(add)
    } else if (exe === 'git') {
      let dir = cwd
      while (args[0]?.startsWith('-')) {
        const flag = args.shift()
        if (flag === '-C') dir = shellPath(dir, args.shift(), dialect)
        else if (flag === '-c' || flag === '--git-dir') args.shift()
        else if (flag === '--work-tree') dir = path(args.shift())
        else if (flag.startsWith('--work-tree=')) dir = path(flag.slice(12))
      }
      if ((gitWrite.test(args[0]) || worker && args[0] === 'clean') &&
          !(args[0] === 'stash' && /^(list|show)$/.test(args[1]))) {
        let root = realTarget(dir)
        while (!existsSync(join(root, '.git')) && dirname(root) !== root) root = dirname(root)
        paths.push(dirname(root) === root ? dir : root)
      }
      if (worker && args[0] === 'worktree' && /^(add|remove|move)$/.test(args[1])) {
        const operands = args.slice(2).filter((arg, i) => !arg.startsWith('-') && !/^(-[bB]|--reason)$/.test(args[i + 1]))
        paths.push(shellPath(dir, operands[0], dialect))
        if (args[1] === 'move') paths.push(shellPath(dir, operands[1], dialect))
      }
      const output = option(/^--output$/) ?? args.find(a => a.startsWith('--output='))?.slice(9)
      if (output) add(output)
    } else if (/^(?:sed|perl)$/.test(exe)) {
      inPlaceFiles(exe, args).forEach(add)
    } else if (/^(?:node|python[\d.]*|py|ruby)$/.test(exe) && args[0] !== '-m') {
      const code = option(/^(?:-c|-e|--eval)$/) ?? (stdin === '-' && input)
      if (code) scriptWrites(code, add)
    } else if (/^\[(?:system\.)?io\./i.test(first)) {
      scriptWrites(first, add)
    } else if (/^(?:npm|yarn|pnpm|bun|pip\d*)$/.test(exe) &&
        (/^(?:i|ci|install|add|remove|uninstall|update|upgrade)$/.test(args.find(a => !a.startsWith('-'))) || (exe === 'yarn' && !args.length))) {
      add(option(/^--(?:prefix|dir|cwd)$/))
    } else formatFiles(exe, args).forEach(add)
  }
  const scopes = []
  for (const { words, outputs, input, inputFile, op, assignment } of commands(command, powershell, lookup)) {
    outputs.forEach(add)
    if (assignment) {
      let value
      if (assignment.literal && words.length === 1) value = words[0]
      else if (/^join-path$/i.test(words[0]) && words.length === 3) value = words[1] + '/' + words[2]
      else if (!assignment.literal) inspect(words, input, inputFile)
      variables.set(key(assignment.name), op === '|' ? undefined : value)
    } else {
      if (dialect === 'bash') {
        const bindings = words[0] === 'export' ? words.slice(1) : words
        if (bindings.every(word => /^[a-z_]\w*=/i.test(word))) {
          for (const binding of bindings) {
            const i = binding.indexOf('=')
            variables.set(binding.slice(0, i), binding.slice(i + 1))
          }
        }
        if (words[0] === 'for') variables.delete(words[1])
      }
      inspect(words, input, inputFile)
    }
    if (op === '(') {
      scopes.push({ cwd, variables })
      variables = new Map(variables)
    }
    if (op === ')' && scopes.length) {
      ({ cwd, variables } = scopes.pop())
      if (powershell && /^in$/i.test(words[1]) && words[0].startsWith('$')) variables.delete(key(words[0].slice(1)))
    }
  }
  return paths
}
