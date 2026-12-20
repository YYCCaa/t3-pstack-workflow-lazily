import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function tree(root) {
  const files = new Map()
  function visit(prefix) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name
      if (entry.isDirectory()) visit(path + '/')
      else if (entry.isFile()) files.set(path, readFileSync(join(root, path)))
      else throw Error(`Unexpected link or special file in ${root}: ${path}`)
    }
  }
  visit('')
  return files
}

function check(host, expected, root) {
  const live = tree(root)
  let matches = true
  for (const path of new Set([...expected.keys(), ...live.keys()])) {
    let issue
    if (!expected.has(path)) issue = 'unexpected'
    else if (!live.has(path)) issue = 'missing'
    else if (!expected.get(path).equals(live.get(path))) issue = 'changed'
    else continue
    console.error(`${host}: ${issue} ${path}`)
    matches = false
    process.exitCode = 1
  }
  if (matches) console.log(`${host}: ${expected.size} files match`)
}

const home = homedir()
const repo = join(import.meta.dirname, '..')
const plugin = tree(join(repo, 'plugin'))
const { version } = JSON.parse(plugin.get('.codex-plugin/plugin.json'))
check('codex', plugin, join(home, '.codex/plugins/cache/t3-pstack/t3-pstack', version))

const base = join(home, '.t3/userdata/providers/antigravity')
const plugins = readdirSync(base)
  .map(name => join(base, name, 'config/plugins/t3-pstack'))
  .filter(existsSync)
if (plugins.length !== 1) throw Error(`Expected one Antigravity plugin under ${base}, found ${plugins.length}`)

const shared = new Map([...plugin, ...tree(join(repo, 'profiles/shared'))])
shared.delete('skills/poteto-mode/agents/openai.yaml')
const hosts = {
  claude: join(home, '.local/share/t3-pstack/plugin'),
  antigravity: plugins[0],
}
for (const [host, root] of Object.entries(hosts)) {
  const overrides = tree(join(repo, 'profiles', host))
  check(host, new Map([...shared, ...overrides]), root)
}
