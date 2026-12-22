// test-environment: mxc
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { modules } from './guard.mjs'

const root = join(import.meta.dirname, '..')
const read = file => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n')

test('every test file declares its environment on the first line', () => {
  const files = globSync('**/*.{test,integration}.mjs', { cwd: root, exclude: ['**/node_modules/**', '**/.git/**'] })
  assert.ok(files.length)
  for (const file of files) assert.match(read(file), /^\/\/ test-environment: (host|mxc)\n/, file)
})

test('packaged hooks and verifier guides match the continuity sources', () => {
  for (const file of modules) assert.equal(read('plugin/hooks/' + file), read('continuity/' + file), file)
  const guide = 'plugin/skills/poteto-mode/'
  assert.ok(read(guide + 'dispatch.md').startsWith(read('continuity/main.md').trimEnd()))
  assert.ok(read(guide + 'worker.md').endsWith(read('continuity/worker.md').trimEnd() + '\n'))
  const shipping = read(guide + 'playbooks/shipping.md').split('\n').find(line => line.startsWith('3. '))
  assert.ok(shipping.includes('require MAIN_ID') && read('continuity/playbooks.mjs').includes(shipping))
})
