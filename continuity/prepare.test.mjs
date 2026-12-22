// test-environment: host
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import test from 'node:test'
import { files, manifests, prepare } from './prepare.mjs'
import { verifyProfile } from './verify-profile.mjs'
import { prepareWatcher, watcherFiles } from './watcher.mjs'

const config = join(homedir(), '.config/t3-pstack/continuity-install.json')
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const originals = process.env.PSTACK_ORIGINALS ?? JSON.parse(read(config)).backup

test('a drifted last watcher input leaves every original untouched', t => {
  const stage = mkdtempSync(join(tmpdir(), 'watcher-'))
  t.after(() => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }))
  for (const file of watcherFiles) cpSync(join(originals, 'codex', file), join(stage, file))
  const last = watcherFiles.at(-1)
  writeFileSync(join(stage, last), 'newer version')
  const snapshot = () => watcherFiles.map(file => readFileSync(join(stage, file)))
  const before = snapshot()
  assert.throws(() => prepareWatcher(stage), error =>
    error instanceof assert.AssertionError && error.message.includes(basename(last)))
  assert.deepEqual(snapshot(), before)
})

for (const [host, manifest] of Object.entries(manifests)) {
  test(host + ' prepares the packaged overlays and lists every change for publish and restore', async t => {
    const original = join(originals, host)
    const stage = mkdtempSync(join(tmpdir(), 'pstack-prepare-'))
    t.after(() => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }))
    cpSync(original, stage, { recursive: true })
    prepare(host, stage)
    for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      const name = relative(stage, path).replaceAll('\\', '/')
      const source = join(original, name)
      if (name === manifest || existsSync(source) && readFileSync(source).equals(readFileSync(path))) continue
      assert.ok(files.has(name), 'Missing from publish and restore manifest: ' + name)
    }
    for (const name of files) {
      const shared = join(import.meta.dirname, '../profiles/shared', name)
      const packaged = host !== 'codex' && existsSync(shared) ? shared : join(import.meta.dirname, '../plugin', name)
      assert.equal(read(join(stage, name)), read(packaged), name)
    }
    await verifyProfile(host, stage, manifest)
  })
}
