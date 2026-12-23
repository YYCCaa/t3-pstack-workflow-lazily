import test from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fixture } from './fixture.mjs'
import { auditDirectory } from './checkpoint.mjs'
import { checkpointLayout } from './audit.mjs'

function setup(t) {
  const { repo, home, git } = fixture(t)
  const exclude = join(repo, '.git/info/exclude')
  const start = () => auditDirectory(repo, home, checkpointLayout('test')).validate()
  return { repo, home, git, exclude, start }
}

test('audit preserves local exclusions and leaves project files clean', t => {
  const { exclude, start, git, repo } = setup(t)
  writeFileSync(exclude, 'local')
  start()
  assert.equal(readFileSync(exclude, 'utf8'), 'local\n/.audit/poteto/\n')
  writeFileSync(join(repo, '.audit/poteto/test/file'), 'private')
  assert.equal(git('status', '--porcelain'), '')
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  writeFileSync(exclude, 'unchanged')
  start()
  assert.equal(readFileSync(exclude, 'utf8'), 'unchanged')
})

test('concurrent audit starts create missing info and exclude', async t => {
  const { repo, home, exclude } = setup(t)
  rmSync(join(repo, '.git/info'), { recursive: true })
  const module = new URL('./checkpoint.mjs', import.meta.url)
  await Promise.all(['one', 'two'].map(id => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    'import { auditDirectory } from "' + module + '"; auditDirectory(process.argv[1], process.argv[2], ' +
      '{ base: ".audit/poteto/' + id + '/" }).validate()', repo, home], { windowsHide: true })))
  assert.match(readFileSync(exclude, 'utf8'), /^\/\.audit\/poteto\/$/m)
})

test('audit identifies conflicting rules and tracked audit files in the project', t => {
  const { repo, start, git } = setup(t)
  writeFileSync(join(repo, '.gitignore'), '!/.audit/poteto/\n')
  const fails = pattern => assert.throws(start, e => e.message.includes(repo) && pattern.test(e.message))
  fails(/\.gitignore/)
  const path = '.audit/poteto/other'
  writeFileSync(join(repo, path), 'tracked')
  git('add', '-f', path)
  fails(/tracked/)
})

test('audit refuses a hard-linked exclude or redirected info directory', t => {
  const { repo, home, exclude, start } = setup(t)
  const outside = join(home, 'exclude')
  writeFileSync(outside, 'private')
  rmSync(exclude)
  linkSync(outside, exclude)
  assert.throws(start, /hard link/)
  writeFileSync(join(repo, '.gitignore'), '.audit/\n')
  start()
  rmSync(join(repo, '.gitignore'))
  const info = join(repo, '.git/info')
  rmSync(info, { recursive: true })
  symlinkSync(home, info, 'junction')
  assert.throws(start, /canonical|redirected/i)
  assert.equal(readFileSync(outside, 'utf8'), 'private')
})
