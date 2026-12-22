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
      /^1\. .*$/m,
      '1. Use the T3 PR tools. Follow poteto-mode\'s Dispatch on T3 to assign each PR to an independent `review` or `test` worker in a separate worktree at the PR head. The worker must run the change as a user would, compare it with the base and report the tested commit. The author, CI and bots cannot supply this verdict.',
    ],
    [
      /^3\. \*\*Re-check.*$/m,
      '3. Before verification, run `require MAIN_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA "a.test.mjs b.test.mjs"`. List one or more checkout-relative files. `require` records filenames without checking the suites. A missing or host-only file fails at `verify` and cannot count toward PASS. Show host results separately to the operator. The independent worker runs `verify node --test a.test.mjs b.test.mjs` at the clean head. Before finishing, it runs `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS`. PASS and PASS+NOTES require the newest run of every file across all verifiers to belong to this worker and pass. FAIL needs no runs. Repeat verification after any target change. Delegate any required fetch to an implementation worker.',
    ],
    [
      /^4\. \*\*Land bottom-up.*$/m,
      '4. Confirm the destination is trunk. Only the parent may request the local T3 `pull_request_merge` operation for the lowest verified PR. Set `repository` to OWNER/REPO, `number` to the PR number, `method` to `squash` and `expectedHeadSha` to the verified head. Omit `auto`, `stack` and `environmentId`. Follow the operator approval instructions in Dispatch and retry the same request once. Report any missing host operation or failed check. Never substitute a shell command.',
    ],
    [
      /^5\. .*$/m,
      '5. Use `pull_request_read` to confirm the PR merged into trunk with a merge commit. Use `watch_pull_request` for pending checks or reviews. Stop if the outcome is unknown. For the next PR, delegate retargeting to trunk, the trunk merge and branch publication to the implementation worker. Run `require` again for the updated target. Leave force-pushes to the operator. Repeat independent verification and CI.',
    ],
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
      /Where that playbook says to report a rebase,.*$/m,
      'The owner merges updated trunk into the branch and pushes normally.',
    ],
    [/Then rebase onto current trunk/, 'Then merge current trunk into the branch'],
    [/each rebase restarts CI/, 'each new head restarts CI'],
    [
      /Force-push only your own branch,.*$/m,
      'Report unexpected pushes to the parent. Leave force-pushes to the operator.',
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
      '   Have the owner fetch trunk. If it changed, merge it into the branch, rerun checks and obtain a fresh verdict.',
    ],
    [
      /Replace a stuck agent at once, without waiting for its stop to land\./,
      'Cancel a stuck agent. Wait for termination and no pending descendants before replacing it.',
    ],
  ])
  edit('playbooks/worktree-cleanup.md', [
    [/Verify usage before deleting/, 'Verify usage before recommending removal'],
    [
      /^4\. .*$/m,
      '4. Hold any worktree with tracked edits, untracked or ignored files, unreachable commits, active chats or unknown status. Report the paths and reasons. Never prune missing worktrees or delete files to clear a hold.',
    ],
    [
      /^5\. .*$/m,
      '5. Have the implementation worker run `node "<plugin root>/hooks/git-checks.mjs" clean REPO ABSOLUTE_TARGET` per candidate. Stop on any error. Give the operator the confirmed paths and audit results. Only the operator removes worktrees.',
    ],
    [/the worktrees pruned/, 'the worktrees recommended for removal'],
  ])
}
