import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const types = {
  design: ['judgment and prose'],
  execute: ['feature, refactoring', 'bug-fix', 'perf-issue', 'hillclimb', 'swarm workers'],
}
const levels = new Set(['low', 'medium', 'high', 'xhigh'])
const providers = {
  claude: { instance: 'claudeAgent', family: 'claude', option: 'effort', fallback: 'claude-opus-5-6' },
  codex: { instance: 'codex', family: 'gpt', option: 'reasoningEffort', fallback: 'gpt-6.3-astra' },
  gemini: { instance: 'antigravity', family: 'gemini', option: 'thought_level', fallback: 'gemini-4-neon' },
}

export function readModels(path) {
  const bytes = readFileSync(path)
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8'
  const raw = bytes.toString(encoding)
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  return { text: raw.slice(bom.length), bom, encoding, bytes }
}

function level(entry) {
  if (!entry) return
  const value = Object.values(providers).map(p => entry.options[p.option]).find(Boolean)
  if (value) return levels.has(value) ? value : 'xhigh'
}

export function route(path, args, session, active) {
  const [type, provider] = args
  if (type === 'review') throw Error('Review panels must stay mixed because they need at least two model families.')
  const selected = type === 'all' ? Object.values(types).flat() : Object.hasOwn(types, type) && types[type]
  if (args.length && (!selected || args.length !== 2 || !Object.hasOwn(providers, provider)))
    throw Error('Use route [design|execute|all claude|codex|gemini]')

  const root = import.meta.url.endsWith('/hooks/route.mjs') ? '../' : '../plugin/'
  const plugin = createRequire(new URL(root, import.meta.url))
  const { parseSheet, checkSheet, parseEntry, family } = plugin('./skills/setup-pstack/scripts/t3-sheet.mjs')
  const { roles, tiers, retired } = plugin('./models.json')
  const file = realpathSync(path)
  const { text, bom, encoding, bytes } = readModels(file)
  if (!Buffer.from(bom + text, encoding).equals(bytes))
    throw Error('Cannot read the model sheet without losing data. Save it as UTF-8 and retry.')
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
  function choices(role) {
    const value = byRole.get(role)?.value
    const current = value && parseEntry(value)
    return Object.fromEntries(Object.entries(providers).map(([name, provider]) => {
      const { instance, option, fallback } = provider
      const matches = entry => entry?.providerInstanceId === instance && family(entry.model) === provider.family
      if (matches(current)) return [name, value]
      const source = entries.find(matches)
      const model = source?.model ?? fallback
      return [name, instance + '/' + model + ' ' + option + '=' + (level(current) ?? level(source) ?? 'high')]
    }))
  }
  function differences(models) {
    const diff = new Map()
    if (models === undefined || models === text) return diff
    const pinned = new Map(parseSheet(models).map(row => [row.key, row.value]))
    for (const role of defaults.keys()) {
      const value = pinned.get(role)
      if (value !== byRole.get(role)?.value) diff.set(role, value ?? null)
    }
    return diff
  }
  if (!args.length) {
    const diff = differences(active?.models)
    const group = names => Object.fromEntries(names.map(name => {
      const current = byRole.get(name)?.value ?? defaults.get(name)
      const panel = panels.includes(name)
      if (panel && !diff.has(name)) return [name, current]
      return [name, { current, ...(!panel && choices(name)), ...(diff.has(name) && { pinned: diff.get(name) }) }]
    }))
    const view = { Design: group([...types.design, 'arena runners']), Execute: group(types.execute),
      Review: group(panels.filter(name => name !== 'arena runners')) }
    if (diff.size) view.message = 'This chat delegates with the pinned entries until a switch or its next begin.'
    return view
  }

  const lines = text.split(/(?<=\n)/)
  const eol = text.match(/\r?\n/)?.[0] ?? '\n'
  const updates = {}
  for (const role of selected) {
    const target = choices(role)[provider]
    const row = byRole.get(role)
    if (row?.value === target) continue
    updates[role] = { old: row?.value ?? null, new: target }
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
  const previous = active ? session.pinModels(active.id, next, publish) : publish()
  for (const [role, pinned] of differences(previous)) {
    const old = byRole.get(role)?.value ?? null
    updates[role] ??= { old, new: old }
    updates[role].pinned = pinned
  }
  if (!Object.keys(updates).length) return { updates, message: 'Nothing changed on the model sheet.' }
  if (text === next) return { updates, message: 'The sheet was already set. This chat now uses it. Running workers keep their models. Other chats pick it up at their next begin.' }
  return { updates, message: 'This chat uses the new sheet for its next delegation. Running workers keep their models. Other chats pick it up at their next begin.' }
}
