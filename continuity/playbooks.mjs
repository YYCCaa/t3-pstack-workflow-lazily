import { copyFileSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'

const base = 'skills/poteto-mode/playbooks/'
// The pull request workflow. Landing replaces it. The installer needs every name, to delete it and to restore it.
export const removed = [
  ...['opening-a-pr', 'babysit', 'shipping'].map((name) => base + name + '.md'),
  ...['fix-ci', 'get-pr-comments', 'make-pr-easy-to-review'].map((name) => 'skills/' + name + '/SKILL.md'),
  'skills/poteto-mode/references/bugbot-triage.md',
  ...['.prettierrc.json', 'bootstrap.ts', 'bun.lock', 'package.json',
    ...['cli.test.ts', 'cli.ts', 'fakes.test-helper.ts', 'github.test.ts', 'github.ts', 'policy.test.ts', 'policy.ts',
      'render.ts', 'settle.test.ts', 'settle.ts', 'tsconfig.json', 'types.compile.ts', 'types.ts', 'verdicts.test.ts',
      'watch-pr'].map((name) => 'watch-pr/' + name),
  ].map((name) => 'skills/poteto-mode/scripts/' + name),
]
export const playbooks = [
  ...['landing', 'autopilot-full', 'autopilot-stack', 'worktree-cleanup', 'feature', 'visual-parity', 'authoring-a-skill',
    'bug-fix', 'refactoring', 'perf-issue', 'hillclimb', 'autonomous-run', 'multi-phase-plan', 'investigation', 'pause-safely',
  ].map((name) => base + name + '.md'),
  'README.md',
  'skills/fix-merge-conflicts/SKILL.md',
  'skills/maintain-verification-skill/SKILL.md',
  'skills/poteto-help/SKILL.md',
  'skills/poteto-help/references/recipes.md',
  ...removed,
]

export function dropEmptyFolders(dir, names) {
  for (let folders = new Set(names.map(dirname)); folders.size;) {
    const parents = new Set()
    for (const folder of folders) {
      if (folder === '.') continue
      try { if (readdirSync(join(dir, folder)).length) continue } catch { continue }
      rmdirSync(join(dir, folder))
      parents.add(dirname(folder))
    }
    folders = parents
  }
}

export function preparePlaybooks(dir) {
  for (const name of removed) rmSync(join(dir, name))
  dropEmptyFolders(dir, removed)
  function edit(name, replacements, root = 'skills/poteto-mode') {
    const path = join(dir, root, name)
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
  edit('playbooks/perf-issue.md', [[/in the PR\./, 'in the commit message.']])
  edit('playbooks/autopilot-stack.md', [[/^[\s\S]+/, '### Autopilot-stack\n\nFollow [Landing](landing.md) for each branch in dependency order. Stop at the requested review boundary and report each branch and verdict. Recheck after every move of the source branch.\n']])
  edit('SKILL.md', [
    [/^.*PR status .*$/m, '- Finishing a change, checking review status or landing a stack calls for [Landing](playbooks/landing.md). Open a pull request only when the user asks for one, with T3\'s pull request tools.'],
    [/Eval, Babysit, Shipping,/, 'Eval, Landing,'],
    [/, Opening a PR\.$/m, '.'],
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
  edit('playbooks/autonomous-run.md', [
    [/all N PRs merged/, 'all N branches landed'],
    [/in their own PR\./, 'in their own branch.'],
  ])
  edit('playbooks/investigation.md', [[/No PR, no babysit, no/, 'No branch, no landing, no']])
  edit('playbooks/pause-safely.md', [[/No PR and no push unless you already had one out\./, 'Do not land and do not push.']])
  edit('playbooks/multi-phase-plan.md', [
    [/multi-PR plan/, 'multi-branch plan'],
    [/the PR ids in landing order/, 'the branches in landing order'],
    [/which PRs are independent and branch from trunk/, 'which branches are independent and start from the source branch'],
    [/Then one section per PR\. One PR is/, 'Then one section per branch. One branch is'],
    [/A PR is verified/, 'A branch is verified'],
    [/A PR that changes an interaction waits for the operator's review before merge\./, "A branch that changes an interaction waits for the operator's review before it lands."],
    [/the trunk baseline/, 'the source branch baseline'],
    [/the PR ids with/, 'the branches with'],
  ])
  edit('fix-merge-conflicts/SKILL.md', [
    [/^3\. Prefer .*$/m, '3. Keep what both sides were trying to do. If both cannot be true for a user, do not pick a side: abort and report the clash, per step 4 of [Landing](../poteto-mode/playbooks/landing.md).'],
  ], 'skills')
  edit('maintain-verification-skill/SKILL.md', [
    [/at most one PR of/, 'at most one branch of'],
    [/No branch, no PR\./, 'No branch.'],
    [/one PR ships proven/, 'one branch lands proven'],
    [/keep it out of this PR\./, 'keep it out of this branch.'],
    [/one PR of proven corrections, re-read every changed file first\./, 'one branch of proven corrections, landed per [Landing](../poteto-mode/playbooks/landing.md). Re-read every changed file first.'],
    [/no PR, report/, 'no branch, report'],
  ], 'skills')
  edit('poteto-help/SKILL.md', [
    [/The sheet applies to new chats\./, 'Poteto reads the sheet at `begin`.'],
    [/\| Pick a model for each role/, '| Switch providers for design or coding | [`/route`](../route/SKILL.md) |\n| Pick a model for each role'],
    [/The sheet from `\/setup-pstack` applies to new chats\. Start one\./, 'Use `/route` for the next delegation in this chat. Other chats read changes at their next `begin`. Running workers keep their models.'],
    [/ \[Guide page 6\].*?landing a PR\./, ' [Landing](../poteto-mode/playbooks/landing.md) covers review, conflicts and merging.'],
    [/phases or stacked PRs/, 'phases or stacked branches'],
    [/in its own PR,/, 'in its own branch,'],
  ], 'skills')
  edit('poteto-help/references/recipes.md', [
    [/small verifiable PRs, each/, 'small verifiable branches, each'],
    [/small verifiable PRs\. the/, 'small verifiable branches. the'],
    [/^- `\/poteto-mode open the pr\. .*\n- `\/poteto-mode babysit this pr\. .*$/m, '- `/poteto-mode land this branch. small ordered commits, evidence in the commit message.` For status only: `/poteto-mode check on <branch>. anything outstanding?`'],
  ], 'skills')
  edit('README.md', [
    [/panels, schedules, and PR watches/, 'panels, and schedules'],
    [/watching pull requests, checking/, 'landing reviewed branches, checking'],
    [/ Scripts run locally, and PR tools use your GitHub CLI login\./, ' Scripts run locally. Landing backs up the source branch with your Git login. Picks pull from a same-name upstream or the backup branch, and backups go to `BRANCH@{push}` or the same branch on the push remote or `origin`.'],
  ], '.')
  edit('playbooks/autopilot-full.md', [
    [/PRs outside the queue stop at merge-ready\./, 'branches outside the queue stop after their review.'],
    [/^\*\*You own[\s\S]*?(?=^1\. )/m, 'Follow [Landing](landing.md) for every branch.\n\n'],
    [/^2\. [\s\S]*?(?=^6\. )/m, [
      '2. Give each branch one implementation owner. Require the project checks and a commit with a `Contract:` line.',
      '3. Run owners in parallel from the source branch. Have each return decisions, evidence, child IDs and expected runtimes for the main chat.',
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
    [/Per Autonomy, clean and merged and not-in-use proceeds\./, 'Clean and merged and not-in-use proceeds only when the user asked for this cleanup. A finished task or landing never asks for it.'],
    [/Without .*?from origin first\./, 'With the landing gate installed, the audit checks for work merged into any protected source branch. Never remove a source folder.'],
    [/From the main checkout/, 'From the project root'],
    [/and from the T3 threads bound .*?and cross-check every candidate\./,
      'and check registered worker homes in continuity status. Check active and pinned T3 threads too. T3 worktreePath does not identify the registered home.'],
    [
      /a plain `git worktree remove <path>`/,
      'the continuity plugin check `node "<plugin root>/hooks/git-checks.mjs" clean REPO ABSOLUTE_TARGET` first. Stop on any error. Only then run `git worktree remove "ABSOLUTE_TARGET"` from the project root',
    ],
  ])
}
