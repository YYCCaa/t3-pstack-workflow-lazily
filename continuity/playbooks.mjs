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
      '3. Require a fresh verdict for the exact repository, PR, head, base commit and destination branch. Any change invalidates it. Register a verifier in a separate clean checkout with role `verifier`. After testing, the verifier runs the continuity CLI with `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS`, substituting PASS+NOTES or FAIL as appropriate. Fetch the full commits into the parent checkout before merging.',
    ],
    [
      /^4\. \*\*Land bottom-up.*$/m,
      '4. Land the lowest verified PR first. The parent runs only `gh pr merge N --repo OWNER/REPO --squash --match-head-commit HEAD_SHA` from the main checkout after confirming the destination is trunk. No automatic merge or unpinned fallback. Stop if the forge cannot enforce the head. Read back state, baseRefName and mergeCommit. Require MERGED into trunk with a merge commit. Retarget the next PR to trunk, rebase, push only with `git push --force-with-lease=refs/heads/BRANCH:LAST_OWNED_SHA origin HEAD:refs/heads/BRANCH` and repeat independent verification and CI.',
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
      /and merges once steps 4 and 5 clear it\./,
      'and requests a parent merge once steps 4 and 5 clear it.',
    ],
    [
      /and publishes it with `git push --force-with-lease`\./,
      'and asks the parent to publish with an explicit lease pinned to the last owned branch SHA.',
    ],
    [
      /^4\. \*\*Swarm-verify once.*?Fan out/m,
      '4. **Verify each revision.** Require fresh independent verification after every head or base change. Fan out',
    ],
    [
      /^5\. \*\*The owner merges.*$/m,
      '5. **Only the parent merges.** Use Shipping with a verifier receipt for the exact head and trunk commit.',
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
    [
      /ignored paths outside the build and cache directories the audit names/,
      'ignored files including build and cache directories',
    ],
    [
      /--untracked-files=normal --ignored=matching/,
      '--untracked-files=all --ignored --ignore-submodules=none',
    ],
    [
      /a plain `git worktree remove <path>`/,
      'the continuity plugin check `node "<plugin root>/hooks/git-checks.mjs" clean REPO ABSOLUTE_TARGET` first. Stop on any error or remaining file. Only then run `git worktree remove "ABSOLUTE_TARGET"` from the main checkout after operator approval',
    ],
  ])
}
