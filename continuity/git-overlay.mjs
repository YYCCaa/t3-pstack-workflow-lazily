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
    .replace('#   Without it', '#   With a landing gate, local main always wins. Otherwise, without it')
    .replace('if [ -z "$base" ]; then', `gate=$(git rev-parse --path-format=absolute --git-common-dir)/pstack
if [ -f "$gate/config.json" ]; then
	base=refs/heads/$(cat "$gate/branch") || exit 1
	fetch=""
fi
if [ -z "$base" ]; then`)
    .replace('git rev-parse --show-toplevel 2>/dev/null', 'git rev-parse --show-toplevel 2>/dev/null || pwd')
    .replace(
      /\t# Squash-merged.*\n\t# real signal;.*/,
      '\t# Only ancestry proves this exact head merged.',
    )
    .replace(' || [ "$pr" != "-" ]', '')
    // Local main has its own folder. It is never a candidate.
    .replace('[ "$wt" = "$main_wt" ] && continue', '$&\n\t[ "$(git -C "$wt" symbolic-ref --quiet HEAD 2>/dev/null)" = "$base" ] && continue')
  assert.doesNotMatch(updated, /\[ "\$pr" != "-" \]|real signal/)
  assert.match(updated, /elif \[ "\$merged" = YES \]; then bucket=safe/)
  writeFileSync(file, updated)
}
