import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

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

export function writes(tool, args, cmd, cwd, worker) {
  if (shellTool.test(tool)) {
    const shell = args.shell || tool
    const powershell = /(?:powershell|pwsh)/i.test(shell) ||
      (process.platform === 'win32' && !/bash|\bsh\b/i.test(shell))
    return shellWrites(cmd, cwd, worker, powershell)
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
      const fields = /[,{]\s*["']?(cmd|workdir)["']?\s*:\s*/g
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

const change = /^(?:rm|rmdir|rd|unlink|del|erase|touch|mkdir|md|truncate|chmod|chown|tee|tee-object|remove-item|ri|new-item|ni|clear-content|clc|clear-item|cli|set-item|si|set-content|sc|add-content|ac|out-file|export-csv|export-clixml)$/
const copy = /^(?:cp|copy|copy-item|cpi|mv|move|move-item|mi|ren|rename|rename-item|rni)$/
const formatter = /^(?:prettier|eslint|biome|stylelint|dprint|gofmt|ruff|oxlint|clang-format)$/
const gitWrite = /^(?:add|commit|apply|am|checkout|switch|restore|reset|merge|rebase|cherry-pick|revert|stash|pull|rm|mv|clean|update-index|checkout-index)$/

function* commands(source, powershell) {
  source = source.replaceAll('\r\n', '\n')
  const operator = /(?:\d|\*)?>>?(?:&\d)?|<<-?|&&?|\|\|?|[;(){}\n]/y
  const dotnet = /\[(?:system\.)?io\.\w+\]::\w+\s*\([^)\n]*\)/iy
  const escape = powershell ? '`' : '\\'
  let i = 0
  function word() {
    let value = '', quote
    while (i < source.length) {
      const ch = source[i]
      if (!quote && /[\s;&|><(){}]/.test(ch)) break
      i++
      if (ch === quote) {
        if (powershell && source[i] === quote) value += source[i++]
        else quote = undefined
      } else if (!quote && /['"]/.test(ch)) quote = ch
      else if (ch === escape && quote !== "'" && i < source.length &&
          (powershell || (quote ? /["\\$`\n]/ : /[\s;&|><(){}'"\\#]/).test(source[i]))) {
        if (source[i] !== '\n') value += source[i]
        i++
      } else value += ch
    }
    return value
  }

  let words = [], outputs = [], input, skip = 0
  while (i < source.length) {
    if (/[^\S\n]/.test(source[i])) { i++; continue }
    if (source[i] === '#') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (source[i] === '@' && /['"]/.test(source[i + 1]) && source[i + 2] === '\n') {
      const end = source.indexOf('\n' + source[i + 1] + '@', i + 2)
      input = source.slice(i + 3, end < 0 ? source.length : end)
      i = end < 0 ? source.length : end + 3
      continue
    }
    operator.lastIndex = i
    const op = operator.exec(source)?.[0]
    if (!op) {
      if (source[i] === '<') { i++; continue }
      dotnet.lastIndex = i
      const call = dotnet.exec(source)
      if (call) i = dotnet.lastIndex
      words.push(call?.[0] ?? word())
      continue
    }
    i += op.length
    if (op.startsWith('<<')) {
      while (/[ \t]/.test(source[i])) i++
      const marker = word()
      const start = skip || source.indexOf('\n', i) + 1
      if (!start || !marker) continue
      let end = start
      while (end < source.length) {
        const next = source.indexOf('\n', end)
        const line = source.slice(end, next < 0 ? source.length : next)
        if ((op === '<<-' ? line.replace(/^\t+/, '') : line) === marker) break
        end += line.length + 1
      }
      input = source.slice(start, end)
      skip = source.indexOf('\n', end) + 1 || source.length
    } else if (op.includes('>')) {
      if (!op.includes('&')) {
        while (/[ \t]/.test(source[i])) i++
        outputs.push(word())
      }
    } else {
      yield { words, outputs, input, op }
      if (op === '\n' && skip) { i = skip; skip = 0 }
      if (op !== '|' || (words.length && words.join(' ') !== 'cat')) input = undefined
      words = []
      outputs = []
    }
  }
  yield { words, outputs, input }
}

function scriptWrites(code, add) {
  const api = /(?:\b(?:writeFile|appendFile|mkdir|unlink|rm|createWriteStream)(?:Sync)?|\bFile\.(?:write|binwrite|delete)|::(?:Write\w*|Append\w*|Delete|CreateDirectory)|\bopen(?=\([^)]*,\s*['"][wax+]))\s*\(\s*(?:['"]([^'"]+)['"])?/gi
  for (const m of code.matchAll(api)) add(m[1])
  if (/\.(?:write_text|write_bytes|unlink|mkdir)\s*\(/.test(code))
    add(/\bPath\(['"]([^'"]+)/.exec(code)?.[1])
}

function inPlaceFiles(args) {
  const files = []
  let script = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (/^(-[ef]|--expression|--file)$/.test(arg)) { script = true; i++ }
    else if (/^(-[ef].|--(?:expression|file)=)/.test(arg)) script = true
    else if (!arg.startsWith('-')) {
      if (script) files.push(arg)
      script = true
    }
  }
  return files.length ? files : [undefined]
}

function shellWrites(command, cwd, worker, powershell) {
  const paths = []
  const path = file => resolve(cwd, !file || /[$`%*?]/.test(file) ? '.' : file)
  const add = file => {
    if (!/^(?:nul|\/dev\/null|\$null)$/i.test(file)) paths.push(path(file))
  }
  function inspect(words, input) {
    let start = 0
    while (/^(?:do|then|else|!)$/.test(words[start])) start++
    while (/^[a-z_]\w*=/i.test(words[start])) start++
    if (words[start] === 'env') {
      start++
      while (/^(?:-|[a-z_]\w*=)/i.test(words[start])) start++
    }
    const [first, ...args] = words.slice(start)
    if (!first) return
    const exe = first.split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '').toLowerCase()
    const option = pattern => {
      const i = args.findIndex(arg => pattern.test(arg))
      if (i >= 0) return args[i + 1]
    }
    const positional = args.filter(a => !a.startsWith('-') && !/^\/[qsyf]$/i.test(a))
    const target = option(/^-(?:literalpath|filepath|path)$/i) ?? positional[0]
    const stdin = args.find(arg => !arg.startsWith('-') || arg === '-') ?? '-'
    if (/^(?:cmd|pwsh|powershell|bash|sh)$/.test(exe)) {
      const inline = /^[-/](?:c|command|lc)$/i.test(args[0]) && args[1] !== '-'
      const inner = inline ? args.slice(1).join(' ') : stdin === '-' && input
      if (inner) paths.push(...shellWrites(inner, cwd, worker, /^(?:pwsh|powershell)$/.test(exe)))
    } else if (/^(?:cd|chdir|set-location|sl|pushd|push-location)$/.test(exe)) {
      cwd = path(target?.toLowerCase() === '/d' ? positional[1] : target)
    } else if (exe === 'git') {
      let dir = cwd
      while (args[0]?.startsWith('-')) {
        const flag = args.shift()
        if (flag === '-C') dir = resolve(dir, args.shift() || '.')
        else if (flag === '-c' || flag === '--git-dir') args.shift()
        else if (flag === '--work-tree') dir = path(args.shift())
        else if (flag.startsWith('--work-tree=')) dir = path(flag.slice(12))
      }
      if (gitWrite.test(args[0]) && !(args[0] === 'stash' && /^(list|show)$/.test(args[1]))) {
        let root = realTarget(dir)
        while (!existsSync(join(root, '.git')) && dirname(root) !== root) root = dirname(root)
        paths.push(dirname(root) === root ? dir : root)
      }
      if (worker && args[0] === 'worktree' && /^(add|remove|move)$/.test(args[1])) {
        const operands = args.slice(2).filter((arg, i) => !arg.startsWith('-') && !/^(-[bB]|--reason)$/.test(args[i + 1]))
        paths.push(resolve(dir, operands[0] ?? '.'))
        if (args[1] === 'move') paths.push(resolve(dir, operands[1] ?? '.'))
      }
      const output = option(/^--output$/) ?? args.find(a => a.startsWith('--output='))?.slice(9)
      if (output) add(output)
    } else if (copy.test(exe)) {
      add(option(/^-(?:destination|newname)$/i) ?? positional.at(-1))
      if (/^(?:mv|move|move-item|mi|ren|rename|rename-item|rni)$/.test(exe)) add(target)
    } else if (change.test(exe)) {
      if (/^(?:rm|del|touch|mkdir|tee|rmdir|erase|unlink)$/.test(exe) && positional.length)
        positional.forEach(add)
      else add(target)
    } else if (/^(?:sed|perl)$/.test(exe) && args.some(a => /^-(?:\w*i|-in-place)/.test(a))) {
      inPlaceFiles(args).forEach(add)
    } else if (/^(?:node|python[\d.]*|py|ruby)$/.test(exe)) {
      const code = option(/^(?:-c|-e|--eval)$/) ?? (stdin === '-' && input)
      if (code) scriptWrites(code, add)
    } else if (/^\[(?:system\.)?io\./i.test(first)) {
      scriptWrites(first, add)
    } else if (/^(?:npm|yarn|pnpm|bun|pip\d*)$/.test(exe) &&
        (/^(?:i|ci|install|add|remove|uninstall|update|upgrade)$/.test(positional[0]) || (exe === 'yarn' && !args.length))) {
      add(option(/^--(?:prefix|dir|cwd)$/))
    } else if ((formatter.test(exe) || positional.some(a => formatter.test(a))) &&
        args.some(a => /^(?:--write|--fix|--fix-only|-w|-i)$/.test(a)) ||
        /^(?:black|rustfmt)$/.test(exe) && !args.includes('--check') ||
        /^(?:cargo|go|deno|ruff|dotnet)$/.test(exe) && /^(?:fmt|format)$/.test(args[0]) && !args.includes('--check')) {
      add(positional.at(-1))
    }
  }
  const dirs = []
  for (const { words, outputs, input, op } of commands(command, powershell)) {
    outputs.forEach(add)
    inspect(words, input)
    if (op === '(') dirs.push(cwd)
    if (op === ')' && dirs.length) cwd = dirs.pop()
  }
  return paths
}
