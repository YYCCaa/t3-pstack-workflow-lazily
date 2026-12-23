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
  if (shellTool.test(tool)) return shellWrites(cmd, cwd, worker)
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
const tokens = /"[^"]*"|'[^']*'|(?:\d|\*)?>>?(?:&\d)?|&&?|\|\|?|[;\r\n]|[^\s"';&|>]+/g
const unquote = value => value.replace(/^(["'])(.*)\1$/s, '$2')

function shellWrites(command, cwd, worker) {
  const paths = []
  const path = file => resolve(cwd, !file || /[$`%*?]/.test(file) ? '.' : file)
  const add = file => {
    if (!/^(?:nul|\/dev\/null|\$null)$/i.test(file)) paths.push(path(file))
  }
  let words = []
  function inspect() {
    const [first, ...args] = words.map(unquote)
    if (!first) return
    const exe = first.split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '').toLowerCase()
    const option = pattern => {
      const i = args.findIndex(arg => pattern.test(arg))
      if (i >= 0) return args[i + 1]
    }
    const positional = args.filter(a => !a.startsWith('-') && !/^\/[qsyf]$/i.test(a))
    const target = option(/^-(?:literalpath|filepath|path)$/i) ?? positional[0]
    if (/^(?:cmd|pwsh|powershell|bash|sh)$/.test(exe) && /^[-/](?:c|command|lc)$/i.test(args[0])) {
      const inner = args.length === 2 ? args[1] : words.slice(2).join(' ')
      paths.push(...shellWrites(inner, cwd, worker))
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
      add(positional.at(-1))
    } else if (/^(?:node|python[\d.]*|py|ruby)$/.test(exe) || /^\[(?:system\.)?io\./i.test(first)) {
      const code = words.join(' ')
      const api = /(?:\b(?:writeFile|appendFile|mkdir|unlink|rm|createWriteStream)(?:Sync)?|::(?:Write\w*|Append\w*|Delete|CreateDirectory)|\bopen(?=\([^)]*,\s*['"][wax+]))\s*\(\s*(?:['"]([^'"]+)['"])?/gi
      for (const m of code.matchAll(api)) add(m[1])
      if (/\.(?:write_text|write_bytes|unlink|mkdir)\s*\(/.test(code))
        add(/\bPath\(['"]([^'"]+)/.exec(code)?.[1])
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
  const parts = command.match(tokens) ?? []
  for (let i = 0; i <= parts.length; i++) {
    const token = parts[i]
    if (!token || /^[;&|\r\n]/.test(token)) {
      inspect()
      words = []
    } else if (/^[\d*]?>/.test(token)) {
      if (!token.includes('&')) add(unquote(parts[++i] ?? ''))
    } else words.push(token)
  }
  return paths
}
