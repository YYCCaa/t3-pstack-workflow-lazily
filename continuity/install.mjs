// Local overlay for the user's manual-only pstack 3.1.2 installation on Windows.
import { homedir } from 'node:os'
import {
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  copyFileSync,
  renameSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

import { verifyProfile } from './verify-profile.mjs'
import { files, manifests, prepare } from './prepare.mjs'

const home = homedir()
const version = '3.1.2'
const src = join(home, '.local/share/t3-pstack-manual-' + version)
const tool = (file) => import(pathToFileURL(join(src, 'tools', file)))
const { treeDigest, readJson, parseSource, HOME_REPO } = await tool('install/common.mjs')
const { installCodex, doctorCodex } = await tool('install/codex.mjs')
const { hookDigest } = await tool('plugin.mjs')
const config = join(home, '.config/t3-pstack/continuity-install.json')
const previous = existsSync(config) ? readJson(config) : null
const base = join(home, '.t3/userdata/providers/antigravity')
const profiles = readdirSync(base)
  .map((name) => join(base, name, 'config/plugins/t3-pstack'))
  .filter(existsSync)
assert.equal(profiles.length, 1, 'Expected exactly one active Antigravity plugin')
const targets = {
  codex: join(home, '.codex/plugins/cache/t3-pstack/t3-pstack', version),
  claude: join(home, '.local/share/t3-pstack/plugin'),
  antigravity: profiles[0],
}
const hashes = {
  codex: 'cc062d04a75b6618b00c5caeb97b9f0d8b158c42baa704ec85b32d25324a7802',
  claude: '17406c83a622d6508946b6968774e0728d06ccc46cc560c2c13c13badd640fe4',
  antigravity: '3003138f186b1cb1316fddfb1dbd6d12820098d9746e230a8a910ea407570ddc',
}
const hosts = Object.keys(targets)
const backup = previous?.backup || join(home, '.t3/backups', 'continuity-' + randomUUID())
const stage = join(home, '.t3/backups', 'continuity-stage-' + randomUUID())
const text = (path) => readFileSync(path, 'utf8')

async function verifyCodex(dir, write) {
  const source = parseSource(HOME_REPO, home)
  const skills = new Map(
    readdirSync(join(dir, 'skills')).map((n) => [n, text(join(dir, 'skills', n, 'SKILL.md'))]),
  )
  const codexHook = { path: manifests.codex, sha256: hookDigest(text(join(dir, manifests.codex))) }
  const context = {
    source,
    trusted: new Set([source.key]),
    version,
    skills,
    pluginRoot: dir,
    digest: treeDigest(dir),
    codexHook,
  }
  assert.equal(treeDigest(targets.codex), context.digest)
  const cx = { dir: join(home, '.codex'), bin: 'codex' }
  if (write) console.log(await installCodex(cx, context))
  const checks = await doctorCodex(cx, context)
  for (const check of checks) console.log(check.name, check.ok, check.detail)
  if (existsSync(join(dir, 'hooks/pretool.mjs')))
    assert(
      checks.some((c) => c.ok && c.detail?.includes?.('pre_tool_use:0:0 trusted')),
      'Codex guard was not trusted',
    )
  if (checks.some((c) => c.ok === false)) throw Error('Codex verification failed')
}

const mode = process.argv[2] || 'check'
assert(['install', 'check', 'restore'].includes(mode))
if (mode !== 'install') assert(previous, 'No continuity installation recorded')
for (const host of hosts) {
  const actual = treeDigest(targets[host])
  assert(
    actual === hashes[host] || actual === previous?.hashes[host],
    host + ' changed outside this installer. Review before applying.',
  )
  if (previous) assert.equal(treeDigest(join(backup, host)), hashes[host])
}
if (mode === 'check') {
  assert.equal(previous.mode, 'install', 'Continuity has been restored to manual-only')
  for (const host of hosts) {
    assert.equal(treeDigest(targets[host]), previous.hashes[host])
    await verifyProfile(host, targets[host], manifests[host])
    console.log(host, 'matches installed continuity profile')
  }
  await verifyCodex(targets.codex, false)
} else {
  mkdirSync(stage, { recursive: true })
  if (!previous) {
    mkdirSync(backup, { recursive: true })
    for (const host of hosts) cpSync(targets[host], join(backup, host), { recursive: true })
  }
  const digests = {}
  for (const host of hosts) {
    const from = join(backup, host),
      to = join(stage, host)
    assert.equal(treeDigest(from), hashes[host])
    cpSync(from, to, { recursive: true })
    if (mode === 'install') {
      prepare(host, to)
      await verifyProfile(host, to, manifests[host])
    }
    digests[host] = treeDigest(to)
  }
  // Save the last working copies for rollback without touching unrelated settings.
  const live = join(stage, 'previous')
  for (const host of hosts) cpSync(targets[host], join(live, host), { recursive: true })
  function publish(from) {
    for (const host of hosts) {
      const dest = targets[host]
      for (const name of [...files, manifests[host]]) {
        const input = join(from, host, name),
          output = join(dest, name)
        if (!existsSync(input)) {
          if (existsSync(output)) renameSync(output, join(stage, host + '-' + randomUUID() + '.old'))
          continue
        }
        const tmp = output + '.' + randomUUID()
        copyFileSync(input, tmp)
        renameSync(tmp, output)
      }
      assert.equal(treeDigest(dest), treeDigest(join(from, host)))
    }
  }
  try {
    publish(stage)
    await verifyCodex(join(stage, 'codex'), true)
    const tmp = config + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify({ backup, hashes: digests, mode }, null, 2))
    renameSync(tmp, config)
  } catch (error) {
    publish(live)
    await verifyCodex(join(live, 'codex'), true)
    throw error
  }
  // Only the freshly generated staging directory is disposable. Keep the verified originals.
  assert.equal(dirname(realpathSync(stage)), realpathSync(join(home, '.t3/backups')))
  assert.equal(realpathSync(stage), stage)
  rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
  console.log(mode, 'completed. Original plugin backup:', backup)
}
