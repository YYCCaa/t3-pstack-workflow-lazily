// test-environment: host
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { audit, verify } from './desktop.mjs'

test('desktop main audit requires ignored untracked paths and appends decisions', async t => {
  const { repo, git } = fixture(t)
  const id = randomUUID()
  const base = '.audit/poteto/' + id + '/'
  const save = (name, text = 'ready') => audit(repo, id, [name, text], () => {})
  const read = name => readFileSync(join(repo, base, name), 'utf8')
  await assert.rejects(save('plan.md'))
  assert.equal(existsSync(join(repo, base)), false)
  writeFileSync(join(repo, '.gitignore'), '/.audit/poteto/\n')
  for (const name of ['plan.md', 'resume.md', 'scratch/test.txt', 'evidence/check.md']) {
    assert.deepEqual(await save(name), { path: base + name })
    assert.equal(read(name), 'ready')
  }
  await save('plan.md', 'updated\\nplan')
  assert.equal(read('plan.md'), 'updated\nplan')
  await save('decisions.tsv', '1\\tstart')
  await save('decisions.tsv', '2\\tend\\n')
  assert.equal(read('decisions.tsv'), '1\tstart\n2\tend\n')
  await save('scratch/decisions.tsv', 'draft')
  await save('scratch/decisions.tsv', 'replacement')
  assert.equal(read('scratch/decisions.tsv'), 'replacement')
  assert.equal(git('status', '--porcelain', '--', base), '')
  git('add', '-f', base + 'plan.md')
  await assert.rejects(save('resume.md', 'changed'), /untracked/)
  assert.equal(read('resume.md'), 'ready')
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
})

test('desktop audit refuses redirects, links, invalid destinations and stale bindings', async t => {
  const { repo, home } = fixture(t)
  const id = randomUUID()
  const base = join(repo, '.audit/poteto', id)
  const save = (name, record = id) => audit(repo, record, [name, 'bad'], () => {})
  writeFileSync(join(repo, '.gitignore'), '/.audit/poteto/\n')
  for (const name of ['../plan.md', 'checkpoint.json', 'DECISIONS.TSV', 'scratch/../plan.md',
    'scratch/CON.txt', 'scratch/x.txt:stream', 'evidence/.git/config', 'scratch\\x.txt'])
    await assert.rejects(save(name), /destination/)
  await assert.rejects(save('plan.md', '../other'), /destination/)
  await assert.rejects(audit(repo, id, ['plan.md', 'bad'], () => { throw Error('stale') }), /stale/)
  mkdirSync(base, { recursive: true })
  linkSync(join(repo, 'tracked'), join(base, 'plan.md'))
  await assert.rejects(save('plan.md'), /hard link/)
  symlinkSync(home, join(base, 'scratch'), 'junction')
  await assert.rejects(save('scratch/escape.txt'))
  assert.equal(existsSync(join(home, 'escape.txt')), false)
  const other = randomUUID()
  symlinkSync(home, join(repo, '.audit/poteto', other), 'junction')
  await assert.rejects(save('plan.md', other))
  assert.equal(existsSync(join(home, 'plan.md')), false)
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
})

test('desktop verification cannot write the main project', async t => {
  const { repo } = fixture(t)
  const gitDir = join(repo, '.git')
  const check = (...args) => verify({ cwd: repo, commonDir: gitDir, gitDir }, args)
  writeFileSync(join(repo, 'host.test.mjs'), "// test-environment: host\nimport 'koffi'")
  await assert.rejects(check('node', '--test', 'host.test.mjs'), /host-only test/)
  await assert.rejects(check('node', '--test'), /host-only test/)
  writeFileSync(join(repo, 'test.cjs'), "require('node:fs').writeFileSync('tracked', 'bad')")
  assert.equal((await check('git', 'status', '--short')).exitCode, 0)
  const result = await check('node', '--test', 'test.cjs')
  assert.notEqual(result.exitCode, 0)
  assert.match(result.stdout + result.stderr, /EPERM|EACCES/)
  assert.match(result.stdout, /# fail 1/)
  assert.equal(readFileSync(join(repo, 'tracked'), 'utf8'), 'original')
})
