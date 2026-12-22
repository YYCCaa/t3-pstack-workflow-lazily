// test-environment: host
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { files, manifests, prepare } from './prepare.mjs'
import { verifyProfile } from './verify-profile.mjs'

const config = join(homedir(), '.config/t3-pstack/continuity-install.json')
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')

for (const [host, manifest] of Object.entries(manifests)) {
  test(host + ' prepares the packaged overlays and lists every change for publish and restore', async t => {
    const original = join(process.env.PSTACK_ORIGINALS ?? JSON.parse(read(config)).backup, host)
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
