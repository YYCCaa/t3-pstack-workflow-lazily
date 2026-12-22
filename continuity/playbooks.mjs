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
      '3. Before verification, run `require MAIN_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA "a.test.mjs b.test.mjs"`. List one or more checkout-relative files. The gate can require only MXC suites. Show host results separately to the operator. The independent worker runs `verify node --test a.test.mjs b.test.mjs` at the clean head. Before finishing, it runs `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS`. PASS and PASS+NOTES require this worker’s latest passing run for each file. FAIL needs no runs. Repeat verification after any target change. Delegate any required fetch to an implementation worker.',
    ],
    [
      /^4\. \*\*Land bottom-up.*$/m,
      '4. Confirm the destination is trunk. Only the parent may request the local T3 `pull_request_merge` operation for the lowest verified PR. Set `repository` to OWNER/REPO, `number` to the PR number, `method` to `squash` and `expectedHeadSha` to the verified head. Omit `auto`, `stack` and `environmentId`. Follow the operator approval instructions in Dispatch and retry the same request once. Report any missing host operation or failed check. Never substitute a shell command.',
    ],
    [
      /^5\. .*$/m,
      '5. Use `pull_request_read` to confirm the PR merged into trunk with a merge commit. Use `watch_pull_request` for pending checks or reviews. Stop if the outcome is unknown. Before the next PR, request authorized retargeting and delegate any rebase and branch publication to its implementation worker. If a force push is required, stop for a controlled operation with an explicit `--force-with-lease` pinned to the last owned SHA. Repeat independent verification and CI.',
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
