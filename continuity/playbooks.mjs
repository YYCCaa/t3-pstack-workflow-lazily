import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const base = 'skills/poteto-mode/playbooks/'
export const playbooks = ['landing', 'opening-a-pr', 'babysit', 'shipping', 'autopilot-full', 'autopilot-stack', 'worktree-cleanup',
  'feature', 'visual-parity', 'authoring-a-skill', 'bug-fix', 'refactoring', 'perf-issue', 'hillclimb'].map(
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
  copyFileSync(new URL('landing.md', import.meta.url), join(dir, base, 'landing.md'))
  for (const book of ['feature', 'visual-parity', 'authoring-a-skill', 'bug-fix', 'refactoring', 'perf-issue', 'hillclimb'])
    edit('playbooks/' + book + '.md', [[/\*\*Opening a PR\*\*/, '**Landing**']])
  for (const book of ['opening-a-pr', 'babysit', 'shipping'])
    edit('playbooks/' + book + '.md', [[/^/, 'For local changes follow [Landing](landing.md) and stop here. The steps below apply only to explicitly requested PR work.\n\n']])
  edit('playbooks/perf-issue.md', [[/in the PR\./, 'in the commit message.']])
  edit('playbooks/autopilot-stack.md', [[/^[\s\S]+/, '### Autopilot-stack\n\nFollow [Landing](landing.md) for each branch in dependency order. Stop at the requested review boundary and report each branch and verdict. Recheck after every move of local main.\n']])
  edit('SKILL.md', [
    [/^.*PR status .*$/m, '- Finishing a change, checking review status or landing a stack calls for [Landing](playbooks/landing.md).'],
    [/Eval, Babysit, Shipping,/, 'Eval, Landing, Babysit, Shipping,'],
    [/, the same way Shipping step 1 .*?\./, '.'],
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
    [/^\*\*You own[\s\S]*?(?=^1\. )/m, 'Follow [Landing](landing.md) for every branch.\n\n'],
    [/^2\. [\s\S]*?(?=^6\. )/m, [
      '2. Give each branch one implementation owner. Require the project checks and a commit with a `Contract:` line.',
      '3. Run owners in parallel from local main. Have each return decisions, evidence, child IDs and expected runtimes for the main chat.',
      '4. For the next branch, require `landing check`, reconciliation and `ready`. Have an independent reviewer inspect the detached head and file `verdict`.',
      '5. The main chat runs `landing land` after a pass. Report backup failures. Repeat from step 4 for the next branch.\n',
    ].join('\n')],
    [/covering each PR.*$/m, 'covering each branch, verdict, landing, open gates and follow-ups.'],
    [
      /Replace a stuck agent at once, without waiting for its stop to land\./,
      'Cancel a stuck agent. Wait for termination and no pending descendants before replacing it.',
    ],
  ])
  edit('playbooks/worktree-cleanup.md', [
    [/Without .*?from origin first\./, 'With the landing gate installed, the audit always checks against local main.'],
    [/From the main checkout/, 'From the project root'],
    [/and from the T3 threads bound .*?and cross-check every candidate\./,
      'and check registered worker homes in continuity status. Check active and pinned T3 threads too. T3 worktreePath does not identify the registered home.'],
    [
      /a plain `git worktree remove <path>`/,
      'the continuity plugin check `node "<plugin root>/hooks/git-checks.mjs" clean REPO ABSOLUTE_TARGET` first. Stop on any error. Only then run `git worktree remove "ABSOLUTE_TARGET"` from the project root',
    ],
  ])
}
