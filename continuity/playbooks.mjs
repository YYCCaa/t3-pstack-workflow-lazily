import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const base = 'skills/poteto-mode/playbooks/'
export const playbooks = ['shipping', 'autopilot-full', 'worktree-cleanup'].map(
  (name) => base + name + '.md',
)

export function preparePlaybooks(dir) {
  function edit(name, replacements) {
    const path = join(dir, 'skills/poteto-mode', name)
    let value = readFileSync(path, 'utf8')
    for (const [pattern, replacement] of replacements) {
      assert.match(value, pattern)
      value = value.replace(pattern, () => replacement)
    }
    writeFileSync(path, value)
  }
  edit('SKILL.md', [
    [
      /Autopilot-full's audit still replaces .*?per that playbook\./,
      'Autopilot-full must also wait for termination before replacement.',
    ],
    [
      /^\*\*Session overrides:.*$/m,
      '**Session overrides** let routine work continue. They never approve destructive operations, messages, deployments or merges.',
    ],
    [
      /^\*\*Just do it\.\*\*.*$/m,
      'Proceed with reversible work within the user’s request. Get explicit authorization before sending external messages.',
    ],
  ])
  edit('playbooks/shipping.md', [
    [
      /^3\. \*\*Re-check.*$/m,
      '3. Require a fresh verdict for the exact repository, PR, head, base commit and destination branch. Any change invalidates it. The verifier names both commits in the verdict.',
    ],
    [
      /^4\. \*\*Land bottom-up.*$/m,
      '4. Land the lowest verified PR first. Confirm the destination is trunk. Use `gh pr merge N --repo OWNER/REPO --squash --match-head-commit HEAD_SHA`. No automatic merge or unpinned fallback. Stop if the forge cannot enforce the head. Read back state, baseRefName and mergeCommit. Require MERGED into trunk with a merge commit. Retarget the next PR to trunk, rebase, push only with `git push --force-with-lease=refs/heads/BRANCH:LAST_OWNED_SHA origin HEAD:refs/heads/BRANCH` and repeat independent verification and CI.',
    ],
    [/watch-pr --queued-stack/, 'watch-pr --queued-stack --expected-base TRUNK'],
    [/merge queue or auto-merge/, 'merge queue'],
  ])
  edit('playbooks/autopilot-full.md', [
    [
      /^A verdict covers.*$/m,
      'Every head or base change requires a fresh independent verdict and green CI. Follow Shipping steps 3 and 4.',
    ],
    [
      /and publishes it with `git push --force-with-lease`\./,
      'and publishes with an explicit lease pinned to the last owned branch SHA.',
    ],
    [
      /^4\. \*\*Swarm-verify once.*?Fan out/m,
      '4. **Verify each revision.** Require fresh independent verification after every head or base change. Fan out',
    ],
    [
      /^5\. \*\*The owner merges.*$/m,
      '5. **The owner merges.** Follow Shipping for the verified head and trunk commit.',
    ],
    [
      /^   Right before merging, fetch trunk.*$/m,
      '   Fetch trunk before merging. If it changed, rebase, rerun checks and obtain a fresh verdict.',
    ],
    [
      /Replace a stuck agent at once, without waiting for its stop to land\./,
      'Cancel a stuck agent. Wait for termination and no pending descendants before replacing it.',
    ],
  ])
  edit('playbooks/worktree-cleanup.md', [
    [/From the main checkout/, 'From the project root'],
    [/and from the T3 threads bound .*?and cross-check every candidate\./,
      'and check registered worker homes in continuity status. Check active and pinned T3 threads too. T3 worktreePath does not identify the registered home.'],
    [
      /a plain `git worktree remove <path>`/,
      'the continuity plugin check `node "<plugin root>/hooks/git-checks.mjs" clean REPO ABSOLUTE_TARGET` first. Stop on any error. Only then run `git worktree remove "ABSOLUTE_TARGET"` from the project root',
    ],
  ])
}
