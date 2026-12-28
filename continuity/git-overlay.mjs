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
    .replace('#   Without it', '#   With a landing gate, its source branches always win. Otherwise, without it')
    .replace('if [ -z "$base" ]; then', `gate=$(git rev-parse --path-format=absolute --git-common-dir)/pstack
sources=""
list="$gate/sources"
[ -f "$list" ] || list="$gate/branch"
if [ -s "$list" ]; then
	sources=$(sed 's#^#refs/heads/#' "$list") || exit 1
	base=refs/heads/$(head -n 1 "$list")
	fetch=""
fi
if [ -z "$base" ]; then`)
    .replace('git rev-parse --show-toplevel 2>/dev/null', 'git rev-parse --show-toplevel 2>/dev/null || pwd')
    .replace(
      /\t# Squash-merged.*\n\t# real signal;.*/,
      '\t# Only ancestry proves this exact head merged.',
    )
    .replace(' || [ "$pr" != "-" ]', '')
    // The folders of source branches are never candidates.
    .replace('[ "$wt" = "$main_wt" ] && continue', '$&\n\tcase "$wt" in "$main_wt"/branches/*) continue ;; esac\n' +
      '\t[ -n "$sources" ] && printf \'%s\\n\' "$sources" | grep -qxF "$(git -C "$wt" symbolic-ref --quiet HEAD 2>/dev/null || echo detached)" && continue')
    .replace(/\tgit merge-base --is-ancestor "\$head" "\$base_ref" 2>\/dev\/null && merged=YES \|\| merged=no/, `\tmerged=no
	while IFS= read -r landed; do
		git merge-base --is-ancestor "$head" "$landed" 2>/dev/null && merged=YES
	done <<< "\${sources:-$base_ref}"`)
    .replace('echo "# base: $base"', 'echo "# base: $(printf \'%s\' "${sources:-$base}" | tr \'\\n\' \' \')"')
  assert.doesNotMatch(updated, /\[ "\$pr" != "-" \]|real signal/)
  for (const text of [/while IFS= read -r landed/, /# base: \$\(printf/, /grep -qxF/]) assert.match(updated, text)
  assert.match(updated, /elif \[ "\$merged" = YES \]; then bucket=safe/)
  writeFileSync(file, updated)
}
