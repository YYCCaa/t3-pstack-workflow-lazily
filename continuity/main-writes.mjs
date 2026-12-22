import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const audit = '.audit/poteto/<active-main-record-id>/'
const mode = 'skills/poteto-mode/'
const book = (name) => mode + 'playbooks/' + name + '.md'
const skill = (name) => 'skills/' + name + '/SKILL.md'
const main = 'Under Poteto, the main chat '
const worker = (task) => [
  /^(# .+)$/m,
  '$1\n\n' +
    main +
    'delegates ' +
    task +
    ' to a separate worker. The following editing steps are for that worker. Standalone use is unchanged.',
]

const edits = {
  [mode + 'SKILL.md']: [
    [
      /^On Codex, read this file whole.*$/m,
      'Read this file in full. On desktop, the main chat reads the needed playbooks and skills before `begin`. During an active desktop task use native reads or run `node "<absolute plugin root>/hooks/continuity.mjs" guide skill` alone to reread this file.',
    ],
    [
      /Copy its steps into .*?never write one file\./,
      "Copy its steps into the session's task tool first, such as `update_plan` on Codex. Without one, the main chat uses `" +
        audit +
        'plan.md`. Workers keep their own checklist in session.',
    ],
  ],
  [mode + 'dispatch.md']: [
    [
      /A child starts in your checkout,.*?(?=A research delegate)/,
      'Use `isolation: "worktree"` on every local Poteto `delegate_task` call. T3 starts from HEAD. Have the owner secure the required base. Preserve uncommitted work separately and transfer it through a reviewed patch. Never silently switch to shared isolation. Check read-only status before and after dispatch. Require the final checkout, branch and HEAD. Have a separate worker integrate reviewed changes under the protected Git rules. Open PRs only from the owning T3 branch. Follow Worktree cleanup for disposal. ',
    ],
    [/or `in-thread: <reason>`/, 'or the reason it remains blocked'],
    [/full tool access/, 'only the tools granted for the role'],
  ],
  [skill('show-me-your-work')]: [
    [
      /Copy `references\/decision-log-template\.tsv` .*Columns:/,
      'Start each new log with the header from `references/decision-log-template.tsv`.',
    ],
    [
      /Use the helper `scripts\/log\.sh/,
      'In an active desktop Poteto main chat, use the installed continuity CLI with `audit decisions.tsv "row"` for the header and subsequent rows. Use literal `\\t` between fields and `\\n` between rows. Skip the shell helpers.\n\nOutside Poteto, use the helper `scripts/log.sh',
    ],
    [
      /By default the log/,
      main +
        'alone appends to `' +
        audit +
        'decisions.tsv`. Workers return evidence. Never commit the audit directory. Delegate any requested published report separately.\n\nOutside Poteto, the log',
    ],
    [/Commit it only when/, 'Outside Poteto, commit it only when'],
    [
      /Read this run's thread/,
      'In enrolled sessions use only available evidence and an authorized auditor for scoped transcripts. Report any missing coverage. Outside enrollment, read this run’s thread',
    ],
  ],
  [skill('figure-it-out')]: [
    [
      /figure-it-out's work is usually/,
      'Keep the Poteto trail ignored. Outside Poteto, this work is usually',
    ],
  ],
  [skill('no-comments')]: [
    [
      /Pass the scope, and no worktree,/,
      'Under Poteto give the worker the scoped changes in its assigned checkout and delegate all deletions, restores, reverts and fixes. Otherwise pass the scope and no worktree,',
    ],
    [
      /Fix trivial accepted flags directly/,
      'Under Poteto delegate even trivial accepted flags to a worker. Otherwise fix trivial accepted flags directly',
    ],
    [/4\. Implement/, '4. Under Poteto the implementation worker owns this step. Implement'],
  ],
  [skill('arena')]: [
    [
      /4\. Give each candidate/,
      '4. Under Poteto use separate worker worktrees from the host. Outside Poteto give each candidate',
    ],
    [
      /On T3 that worktree comes from .*?says so\./,
      'On T3 use host worktree isolation per [Dispatch on T3](../poteto-mode/dispatch.md#dispatch-on-t3). Outside Poteto retain the manual worktree fallback when required.',
    ],
    [
      /Fold each graft in by hand/,
      'Under Poteto delegate integration and every graft to a separate worker. Otherwise fold each graft in by hand',
    ],
  ],
  [skill('interrogate')]: [
    [
      /Copy the scope's uncommitted changes/,
      'Under Poteto delegate reviewer worktree copies to a separate setup worker before inspection. Otherwise copy the scope’s uncommitted changes',
    ],
  ],
  [skill('deslop')]: [worker('all Deslop edits')],
  [skill('fix-ci')]: [worker('CI fixes and builds that write files')],
  [skill('fix-merge-conflicts')]: [worker('conflict resolution, regeneration and validation')],
  [skill('control-ui')]: [
    [
      /^(# .+)$/m,
      '$1\n\n' +
        'On desktop, the active Poteto main chat delegates captures and records their paths with `audit evidence/name.txt "capture path"` under `' +
        audit +
        'evidence/`. Enrolled sessions use only advertised tools and the same evidence directory. Delegate any run that writes elsewhere.',
    ],
  ],
  [book('hillclimb')]: [
    [
      /Build the measurement harness/,
      'Delegate building and running the measurement harness to a worker',
    ],
    [
      /A `decision\.tsv`, .*?note\./,
      'Use `' +
        audit +
        'decisions.tsv`. In the standard row for each attempt record its ID, hypothesis, change, before and after, delta, tests, verdict and note.',
    ],
    [/the `decision\.tsv` path/, 'the `decisions.tsv` path'],
    [/Otherwise revert/, 'Otherwise have the worker revert'],
    [
      /One commit per accepted fix, staging only the files you changed .*?\. Log/,
      'Have the worker request one controlled commit per accepted fix with only its changed paths. Log',
    ],
  ],
  [book('pause-safely')]: [
    [
      /Commit uncommitted edits as one clear/,
      'Have the owning worker preserve only its scoped edits through an authorized controlled commit before stopping. If unavailable, retain the checkout and document pending changes. For a commit use one clear',
    ],
    [
      /For the compaction trigger .*?resume\.md`\./,
      'Use `' + audit + 'resume.md` even for compaction.',
    ],
  ],
  [book('prototype')]: [
    [
      /Build throwaway in an isolated scratch dir/,
      'On desktop, use `audit scratch/name.txt "notes"` for main chat drafts under `' +
        audit +
        'scratch/`. Delegate prototype builds and probes to a worker in its own checkout',
    ],
  ],
  [book('multi-phase-plan')]: [
    [/Write the plan file\./, 'Use `' + audit + 'plan.md`. Delegate delivery to any other path.'],
  ],
  [book('authoring-a-skill')]: [
    [
      /1\. Use the harness/,
      '1. Delegate skill authoring and file changes to a worker. Have it use the harness',
    ],
  ],
  [book('babysit')]: [
    [/needs the rebase/g, 'needs a trunk merge'],
    [/owner's rebase/, 'owner’s trunk merge'],
    [
      /fix real findings/,
      'delegate real fixes, including tiny review edits and CI repairs, to a worker',
    ],
    [/Push that wave/, 'Request controlled publication of that wave'],
  ],
  [book('opening-a-pr')]: [
    [/Rebase into small/, 'Make small'],
    [
      /Work from a git worktree/,
      'Delegate edits, trunk merges and commits to the owning worker. Work from a git worktree',
    ],
  ],
  [book('autonomous-run')]: [
    [
      /^2\. Pick the wake mechanism .*$/m,
      '2. Resume on worker completions and PR watches. Leave any recurring schedule to the operator.',
    ],
  ],
  [book('bug-fix')]: [
    [/Drive a long or stubborn hunt .*?bound to this thread\./, 'Resume on worker completions and PR watches.'],
  ],
  [book('autopilot-stack')]: [
    [/Every `schedule_task` prompt .*$/m, 'If the operator sets a schedule, ask them to include this playbook in its prompt.'],
    [/In place of step 2.*$/m, 'Merge trunk into the stack root and each parent branch into its child. Verify every changed head and base again.'],
  ],
  [book('feature')]: [[/Rebase into small/, 'Make small']],
  [book('refactoring')]: [[/Rebase into small/, 'Make small']],
  [book('session-pickup')]: [
    [
      /Locate the prior trail\./,
      'Read the active record and its `' + audit + 'resume.md` if present. Locate the prior trail.',
    ],
  ],
  [book('autopilot-full')]: [
    [
      /Soon after starting, push and start a decision trail .*?if the parent dies\./,
      'Return decisions and evidence to the main chat for `' +
        audit +
        'decisions.tsv`. Report each `clientRequestId`, state and expected runtime for the host checkpoint. Request controlled publication at startup and after each finished unit.',
    ],
    [
      /^   On the operator's go, arm an hourly audit .*$/m,
      '   Review progress on worker completions and PR watches. The main chat cannot schedule prompts because they could supply an approval code as the operator. Leave optional schedules to the operator. Ask the owner to return the missing evidence. The main chat appends the trail row. If the owner has neither pushed nor returned evidence for the trail by the expected finish time, check for progress or a blocker. Cancel a stuck worker and wait for it and its descendants to stop before replacing it.',
    ],
  ],
  [book('worktree-cleanup')]: [
    [
      /1\. Snapshot and audit\./,
      '1. Delegate the audit to a worker. Leave worktree removal to the operator.',
    ],
  ],
}

export const mainWriteFiles = Object.keys(edits)

export function prepareMainWrites(dir) {
  for (const [file, replacements] of Object.entries(edits)) {
    const path = join(dir, file)
    let text = readFileSync(path, 'utf8')
    for (const [pattern, replacement] of replacements) {
      assert.match(text, pattern, 'Unexpected upstream instruction in ' + file + ' for ' + pattern)
      text = text.replace(pattern, replacement)
    }
    writeFileSync(path, text)
  }
}
