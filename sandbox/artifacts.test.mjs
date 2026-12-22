// test-environment: host
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { artifactBase, openDesktopArtifacts, reserveArtifacts } from './artifacts.mjs'
import { fixture } from './fixture.mjs'
import { verify } from './desktop.mjs'

test('desktop calls reopen only real artifact directories and never replace a file', async t => {
  const { repo, home } = fixture(t)
  const record = { role: 'reviewer', id: randomUUID(), goal: 'CON', createdAt: Date.UTC(2026, 11, 21) }
  const base = 'auditor/' + record.id + '/verification/2026-12-21T00-00-00.000Z/'
  assert.equal(artifactBase(record), base)
  const open = () => openDesktopArtifacts(repo, record)
  const first = open()
  try {
    assert.deepEqual(await first.add({ name: 'one.md', text: 'one' }), { path: base + 'one.md' })
  } finally { first.release() }
  await assert.rejects(first.add({ name: 'late.md', text: 'late' }), /Closed/)
  assert.throws(() => reserveArtifacts(repo, base), { code: 'EEXIST' })
  const directory = join(repo, base)
  const gitDir = join(repo, '.git')
  writeFileSync(join(repo, 'probe.cjs'), [
    "const fs = require('node:fs'), assert = require('node:assert/strict')",
    "for (const file of ['one.md', 'two.md'])",
    "  assert.throws(() => fs.writeFileSync(" + JSON.stringify(base) + " + file, 'bad'), /EACCES|EPERM/)",
  ].join('\n'))
  const probe = await verify({ cwd: repo, commonDir: gitDir, gitDir }, ['node', '--test', 'probe.cjs'])
  assert.equal(probe.exitCode, 0, probe.stdout + probe.stderr)
  linkSync(join(repo, 'tracked'), join(directory, 'link.txt'))
  const second = open()
  try {
    await assert.rejects(second.add({ name: 'ONE.md', text: 'overwrite' }))
    await assert.rejects(second.add({ name: 'link.txt', text: 'overwrite' }))
    assert.deepEqual(await second.add({ name: 'two.md', text: 'two' }), { path: base + 'two.md' })
  } finally { second.release() }
  assert.equal(readFileSync(join(directory, 'one.md'), 'utf8'), 'one')
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
  const outside = join(home, 'outside')
  mkdirSync(outside)
  renameSync(directory, join(home, 'preserved'))
  symlinkSync(outside, directory, 'junction')
  assert.throws(open, /reparse|handle|lock/)
  assert.deepEqual(readdirSync(outside), [])
  writeFileSync(join(repo, 'tester'), '')
  assert.throws(() => openDesktopArtifacts(repo, { ...record, role: 'tester' }))
  assert.throws(() => openDesktopArtifacts(repo, { ...record, role: 'implementation' }))
  assert.throws(() => openDesktopArtifacts(repo, { ...record, id: '../escape' }))
})
