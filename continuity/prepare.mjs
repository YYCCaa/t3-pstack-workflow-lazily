import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { gitFiles, prepareGit } from './git-overlay.mjs'
import { dropEmptyFolders, playbooks, preparePlaybooks, removed } from './playbooks.mjs'
import { dispatchFiles, prepareDispatch } from './dispatch.mjs'
import { modules } from './guard.mjs'
import { mainWriteFiles, prepareMainWrites } from './main-writes.mjs'

export const manifests = {
  codex: 'hooks/codex-hooks.json',
  claude: 'hooks/hooks.json',
  antigravity: 'hooks.json',
}
export const files = new Set([
  ...mainWriteFiles,
  ...dispatchFiles,
  ...modules.map((name) => 'hooks/' + name),
  ...playbooks,
  ...gitFiles,
])

// Makes `dest` hold the named files exactly as `from` does, in either direction.
export function publishFiles(from, dest, names, discard) {
  for (const name of names) {
    const input = join(from, name), output = join(dest, name)
    if (!existsSync(input)) {
      if (existsSync(output)) discard(output)
      continue
    }
    mkdirSync(dirname(output), { recursive: true })
    const tmp = output + '.' + randomUUID()
    copyFileSync(input, tmp)
    renameSync(tmp, output)
  }
  // The Codex check reads a skill from every folder under skills, so an empty one breaks it.
  dropEmptyFolders(dest, removed)
}

export function prepare(host, dir) {
  prepareGit(dir)
  preparePlaybooks(dir)
  prepareDispatch(dir)
  prepareMainWrites(dir)
  for (const file of modules) copyFileSync(new URL(file, import.meta.url), join(dir, 'hooks', file))
  const path = join(dir, manifests[host])
  const json = JSON.parse(readFileSync(path, 'utf8'))
  const ag = host === 'antigravity'
  const hooks = ag ? json['t3-pstack'] : json.hooks
  const events = ag
    ? ['SessionStart', 'PreInvocation', 'Stop']
    : [
        'SessionStart',
        'PreCompact',
        'UserPromptSubmit',
        'PostToolUse',
        'Stop',
        ...(host === 'codex' ? ['Interrupt'] : []),
      ]
  const script = ag ? './hooks/continuity.mjs' : '"${CLAUDE_PLUGIN_ROOT}/hooks/continuity.mjs"'
  const command = 'node --no-warnings ' + script + ' hook ' + host
  for (const event of events) {
    const handler = { type: 'command', command }
    if (host === 'codex') handler.commandWindows = command
    hooks[event] ??= []
    hooks[event].push(ag ? handler : { hooks: [handler] })
  }
  const pre = {
    type: 'command',
    command: 'node --no-warnings ' + script.replace('continuity.mjs', 'pretool.mjs') + ' ' + host,
  }
  if (host === 'codex') pre.commandWindows = pre.command
  hooks.PreToolUse ??= []
  hooks.PreToolUse.push(ag ? { matcher: '*', hooks: [pre] } : { hooks: [pre] })
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n')
}
