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
const routeSkill = 'skills/route/SKILL.md'
const modelFiles = [
  'models.json',
  'skills/arena/SKILL.md',
  'skills/interrogate/SKILL.md',
  'skills/swarm/SKILL.md',
  'skills/poteto-mode/dispatch.md',
  'skills/poteto-mode/playbooks/eval.md',
  'skills/setup-pstack/SKILL.md',
]

function prepareModels(dir) {
  for (const name of modelFiles) {
    const path = join(dir, name)
    const text = readFileSync(path, 'utf8')
      .replaceAll('claudeAgent/claude-opus-5-5 effort=', 'claudeAgent/claude-opus-5-6 effort=')
      .replace('two Opus 5.5 xhigh runs', 'two Opus 5.6 xhigh runs')
      .replace(/Opus 5\.5 runs at standard speed, so never write .*?priced fast mode\. Claude lists no `fastMode` for Fable/, 'Claude lists no `fastMode` for Opus 5.6 or Fable')
      .replace(/Opus 5\.5 runs at standard speed, so leave out .*?priced fast mode\./, 'Claude lists no `fastMode` for Opus 5.6, so never write one.')
      .replace(/^Every other value is the user/m, 'After those checks, apply this rule to every sheet. If `orchestrator_capabilities` with `search: "claude-opus-5-6"` lists `claudeAgent/claude-opus-5-6`, replace each remaining `claudeAgent/claude-opus-5-5` entry in any role with that model. Keep its effort and drop `fastMode`. Keep Opus 5.5 on other provider instances.\n\n$&')
    writeFileSync(path, text)
  }
}

export const files = new Set([
  routeSkill,
  ...modelFiles,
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
  dropEmptyFolders(dest, [...removed, routeSkill])
}

export function prepare(host, dir) {
  prepareGit(dir)
  preparePlaybooks(dir)
  prepareDispatch(dir)
  prepareMainWrites(dir)
  prepareModels(dir)
  mkdirSync(dirname(join(dir, routeSkill)), { recursive: true })
  copyFileSync(new URL('route.md', import.meta.url), join(dir, routeSkill))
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
