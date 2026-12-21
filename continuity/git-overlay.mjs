import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const gitFiles = ['skills/poteto-mode/scripts/worktree-audit.sh']

export function prepareGit(dir) {
  const file = join(dir, gitFiles[0])
  const source = readFileSync(file, 'utf8')
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    '598136a4856a7c27cba9bdd8d7268f5e84c334ee2d4c255846ed6446d3dfc6b6',
    'Expected the original pstack 3.1.2 worktree audit',
  )
  const updated = source
    .replace('ignored files outside build\n# and cache directories', 'all ignored files')
    .replace(/^disposable=[\s\S]*?\n\n/m, '')
    .replace(
      /\t# Squash-merged.*\n\t# real signal;.*/,
      '\t# Only ancestry proves this exact head merged.',
    )
    .replace(
      '--untracked-files=normal --ignored=matching',
      '--untracked-files=all --ignored --ignore-submodules=none',
    )
    .replace(/grep '\^!! ' \| grep -cvE .*/, "grep -c '^!! ')")
    .replace(' || [ "$pr" != "-" ]', '')
  assert.doesNotMatch(updated, /disposable|\[ "\$pr" != "-" \]|real signal/)
  assert.match(updated, /elif \[ "\$merged" = YES \]; then bucket=safe/)
  writeFileSync(file, updated)
}
