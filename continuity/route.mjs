import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const types = {
  design: ['judgment and prose'],
  execute: ['feature, refactoring', 'bug-fix', 'perf-issue', 'hillclimb', 'swarm workers'],
}
const levels = new Set(['low', 'medium', 'high', 'xhigh'])
const providers = {
  claude: { instance: 'claudeAgent', option: 'effort', fallback: 'claude-opus-5-6' },
  codex: { instance: 'codex', option: 'reasoningEffort', fallback: 'gpt-6.3-astra' },
  gemini: { instance: 'antigravity', option: 'thought_level', fallback: 'gemini-4-neon' },
}

export function readModels(path) {
  const bytes = readFileSync(path)
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8'
  const raw = bytes.toString(encoding)
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  return { text: raw.slice(bom.length), bom, encoding }
}

function level(entry) {
  if (!entry) return
  const value = Object.values(providers).map(p => entry.options[p.option]).find(Boolean)
  if (value) return levels.has(value) ? value : 'xhigh'
}

function targets(entries, current) {
  return Object.fromEntries(Object.entries(providers).map(([name, { instance, option, fallback }]) => {
    const source = entries.find(e => e.providerInstanceId === instance && !/fable/i.test(e.model))
    const model = source?.model ?? fallback
    return [name, instance + '/' + model + ' ' + option + '=' + (level(current) ?? level(source) ?? 'high')]
  }))
}

export function route(path, args, session, active) {
  const [type, provider] = args
  if (type === 'review') throw Error('Review panels must stay mixed because they need at least two model families.')
  const selected = type === 'all' ? Object.values(types).flat() : Object.hasOwn(types, type) && types[type]
  if (args.length && (!selected || args.length !== 2 || !Object.hasOwn(providers, provider)))
    throw Error('Use route [design|execute|all claude|codex|gemini]')

  const root = import.meta.url.endsWith('/hooks/route.mjs') ? '../' : '../plugin/'
  const plugin = createRequire(new URL(root, import.meta.url))
  const { parseSheet, checkSheet, parseEntry } = plugin('./skills/setup-pstack/scripts/t3-sheet.mjs')
  const { roles, tiers, retired } = plugin('./models.json')
  const file = realpathSync(path)
  const { text, bom, encoding } = readModels(file)
  const rows = parseSheet(text)
  const defaults = new Map(roles.map(r => [r.role, tiers[r.tier]]))
  const panels = roles.map(r => r.role).filter(role => Array.isArray(defaults.get(role)))
  // Setup writes inherited panels. Validate them as tier defaults, keeping duplicate checks.
  const checked = rows.map(row => {
    if (!panels.includes(row.key) || !['auto', 'inherit-parent'].includes(row.value)) return row
    return { ...row, value: defaults.get(row.key).join(', ') }
  })
  const problems = checkSheet(checked, { roles, defaults: tiers, retired })
  if (problems.length) throw Error(problems.join('\n'))
  const byRole = new Map(rows.map(row => [row.key, row]))
  const entries = rows.filter(row => defaults.has(row.key))
    .flatMap(row => row.value.split(',').map(parseEntry)).filter(Boolean)
  const choices = role => targets(entries, byRole.has(role) ? parseEntry(byRole.get(role).value) : null)
  if (!args.length) {
    const group = names => Object.fromEntries(names.map(name => {
      const current = byRole.get(name)?.value ?? defaults.get(name)
      return [name, panels.includes(name) ? current : { current, ...choices(name) }]
    }))
    return { Design: group([...types.design, 'arena runners']), Execute: group(types.execute),
      Review: group(panels.filter(name => name !== 'arena runners')) }
  }

  const lines = text.split(/(?<=\n)/)
  const eol = text.match(/\r?\n/)?.[0] ?? '\n'
  const updates = {}
  for (const role of selected) {
    const target = choices(role)[provider]
    updates[role] = target
    const row = byRole.get(role)
    if (row) lines[row.line - 1] = lines[row.line - 1].replace(row.value, target)
    else {
      if (lines.at(-1) && !lines.at(-1).endsWith('\n')) lines.push(eol)
      lines.push(role + ': ' + target + eol)
    }
  }
  const next = lines.join('')
  const publish = () => {
    if (text === next) return
    const temp = file + '.' + randomUUID()
    try {
      writeFileSync(temp, bom + next, { encoding, flag: 'wx', mode: 0o600 })
      renameSync(temp, file)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  if (active) session.pinModels(active.id, next, publish)
  else publish()
  return { updates, message: 'This chat uses the new sheet for its next delegation. Running workers keep their models. Other chats pick it up at their next begin.' }
}
