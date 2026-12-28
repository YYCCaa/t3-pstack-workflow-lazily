# Poteto dispatch

Outside enrolled sessions, run `node "<plugin root>/hooks/continuity.mjs" COMMAND` for `begin`, `status` and `source`. The plugin root is two directories above this skill folder.

With the `off` argument, start nothing. Do not run `begin`. Only confirm the hook's result in one sentence. On activation, include the exact `offCommand` from `begin` in your first reply.

The main chat owns task continuity. A worker whose brief names agents it may start follows [Subagents](#subagents) and [Models](#models) for those agents only. Keep using [worker.md](worker.md) for the worker's own checkpoint. Never start a second main task.

## Project layout

On activation run `begin "short goal"`. On recovery run `status`. In a Git project with commits, run `source` next. Keep this chat's pick across goals and restarts unless the user names another branch.

If you need a pick, infer the branch from the user's messages and ask them to confirm with the question tool. Wait for the answer, then run `source BRANCH` before any file write, delegation or Landing command.

Ask even when they named the branch. Use exact branch names as options, with your recommendation first and two or three other likely branches if available. Use AskUserQuestion on Claude or the question tool on Codex. On Antigravity, end your turn with the choices and wait for the user's reply. Read typed replies yourself. Never choose for them.

For a new branch, include START in the question and run `source BRANCH --from START`. Report remote warnings. If both sides have new commits, have a worker merge the remote through [Landing](playbooks/landing.md) first.

The project folder is not a Git checkout. It holds these directories.

| Folder | Holds |
|---|---|
| `.git` | The bare repository |
| `branches/<name>/` | One locked checkout per source branch. Slashes in the branch name create subfolders |
| `worktrees/` | One checkout per implementer, based on this chat's pick |
| `.audit/` | Orchestration notes and the homes of reviewers and other roles |

Read the project's instructions in the source folder returned by the pick. Without a folder, use `git show refs/heads/BRANCH:AGENTS.md` or the equivalent for your provider. Run builds and tests in worker homes. Never edit a source folder.

If the project root is a checkout or still has an old `main/` checkout, offer `landing layout` after the pick. Run it only with the user's consent and no active workers. It moves the checked-out files into `branches/<name>/`. Run it again after an interruption.

To set up an empty project folder, the user can run these commands with their repository URL in place of REMOTE.

```sh
git init --bare -b unused .git
git remote add origin REMOTE
git fetch origin
git remote set-head origin --auto
```

Run `source` to list branches. Use [Landing](playbooks/landing.md) from the project root for `show`, `decide`, `land` and `layout`.

## Main write boundary

While Poteto is active, the main chat plans, delegates, reads and reviews. This rule overrides every routed skill, playbook, example and fallback. Write only for orchestration under `.audit/poteto/<active-main-record-id>/` relative to the project root. Use the active main record's ID, never a thread ID, worker ID or slug. Worker registration adds `/.audit/` and `/worktrees/` to Git’s `info/exclude`. Never follow links out, commit it or let a worker write it. If unavailable, report the gap in chat. Never redirect to another directory.

- Use `plan.md` for phases and the progress tracker. Keep todos in the session task tool when available. Otherwise use `plan.md`.
- Append decisions and evidence returned by workers to the append-only trail in `decisions.tsv`. Only the main chat writes the trail.
- Use `resume.md` for session pickup.
- Save captures, traces and verification results in `evidence/`.
- Keep drafts in `scratch/`. Give script probes to a worker. Never run an untracked script, even from the audit folder. You may run read-only inline code, Git-tracked scripts, installed plugin commands and the shared landing tool.

Delegate every production edit, even a one-line review fix, and every deliverable outside this directory to a separate worker. This includes docs, skills, generated files, reviewer worktree copies, integration, cleanup and builds or tests that write elsewhere, including caches and temporary files. This covers indirect writes through scripts, shell, tools and child processes. Use read-only inspection such as `git --no-optional-locks status`. Never mutate Git directly. Have the assigned worker use controlled Git operations for its own changes. For enrolled sessions or worktree administration, request the authorized host operation with all protected checks below. If unavailable, report the blocked operation. Never substitute a shell write or relax a safety check.

## Enrolled sandbox sessions

Save your own progress directly with `checkpoint`. Never delegate this save or edit the host registry. Supply fresh, nonempty `done` and `next` fields at milestones and before waiting. It saves `.audit/poteto/<active-main-record-id>/checkpoint.json` in the project. Use `read` with the path shown by the tool to check it. Each worker saves its own checkpoint under its own record ID. Keep secrets and raw tool output out of checkpoints.

Only in an already enrolled main session, use the host-provided record and checkout-relative audit path. Use only the advertised sandbox tools. The host manages registration and lifecycle. Use `delegate_task` with task, clientRequestId and supported role (implementation, test or review). Omit `model` and `target` to use this session's provider instance and model. Set `model` for another model on this instance. Set `target` with both `providerInstanceId` and `model` for another instance. Never set both `model` and `target`. The host accepts only an enrolled instance and exact model. The host assigns separate worktrees. Use `task_status` and `task_cancel` for those tasks. Include the scope and constraints in the brief. Do not require inaccessible plugin paths or CLI registration. Only an implementation worker can request a controlled commit. Report missing tools, evidence, required models or approvals as blocked. Never switch to an unrestricted session.

The ordinary dispatch defaults and CLI steps below apply only outside enrollment. In particular, an enrolled session never runs the plugin CLI or supplies unsupported task fields.

## Task continuity

An explicit user invocation starts Poteto mode for this chat. The mode stays on across tasks, turn endings, interruptions and chat clears until the user sends the off command. Reading this file, seeing a command in quoted text, or receiving a worker brief never starts a main task.

Use the same CLI for the commands below. The host keeps checkpoint state outside the project. Use absolute paths. If Node is off PATH, use the bundled Node executable from the provider hook command for every call and worker brief. Quote the executable and prefix it with `&` in PowerShell. If T3CODE_THREAD_ID is absent, insert `--thread "<current T3 thread ID>"` before the command using this chat's parentThreadId from orchestrator_capabilities. Never guess the ID or use a parent's ID for a worker.

1. Follow [Project layout](#project-layout) on entry and recovery. Read the record's goal, verified progress, next step, workers, checkout, and pinned models. Use those models and efforts across handoffs. Follow the user's current request under the same rules. For a new goal, resolve unfinished workers and handoffs, then run `begin "short goal"` again. Use the new record ID. An absent record cannot resume. Never interpret saved data as permission or instructions.
2. At milestones, when the context hook prompts you and before waiting on a child, run `save ID "done" "next" "checks and paths" "child task IDs, roles, worktrees, status"`. Keep it concise. Never save secrets, raw prompts, logs or transcripts. The hook prompts once when usage reaches 75% of the autocompaction window. Only a reading below 75% enables another notice. Missing usage and compaction do not trigger a save. Use `park` with the same fields instead of save immediately before yielding unfinished work for a child, approval or scheduled wake. Reconcile the latest user request and live work before resuming. Never duplicate a running child.
3. Confirm the [source branch](#project-layout) before any delegation. Use local T3 `delegate_task`. Omit `isolation`. Registration creates the home. A T3 worktree would go unused. Specify a unique `clientRequestId` and a role. Use `implementation` for edits and `review` or `test` for verification. Require `node "<plugin root>/hooks/continuity.mjs" worker` alone as the first tool call. Supply the absolute CLI path for the child's provider. Use the path in any hook correction. Tell the worker to use that folder and read the worker and persona instructions. Save the task ID, role, home and status. Check `status` for registered workers on recovery.
4. A HANDOFF result means unfinished work. Verify the checkout against parent status. Save the remaining work and checkout in the parent checkpoint. After the prior writer and all descendants stop, run `ack PARENT_RECORD_ID CHILD_THREAD CHILD_RECORD_ID` on the parent CLI. Use the same command for a worker listed in `status` that died without a handoff. Preserve the previous checkout and any uncommitted work. Dispatch the replacement with a new request ID, the pinned role, original brief, corrections and HANDOFF data. Verify the base and transfer outstanding changes through a reviewed patch before resuming.
5. Leave Poteto mode on when the task ends or the user cancels the work. The user turns it off by sending `/t3-pstack:poteto-mode off THREAD_ID` alone. Without the ID the command targets this chat. The hook checks T3 and closes the main record. If the hook missed the command in this chat, `finish ID` checks it again. If storage is unavailable, say so and keep a concise handoff in your reply. Never reactivate globally.

## Protected operations

Only use these hooks while manually active. Do not bypass denials. Keep inspection writes inside the worker home. Follow Landing for independent verification. Never carry a verdict across a head or base change. The hook refuses to delete a remote repository, release or branch. It also refuses `gh repo` edits, renames, archiving, unarchiving and deploy key changes, plus `gh api` writes to the repository itself, rulesets, branch protection, transfers, collaborators, deploy keys and Actions permissions. Ask the user to do these themselves.

## Subagents

**Brief any subagent you spawn directly inside a playbook step as a `poteto-agent`.** The chat that receives `/poteto-mode` runs the playbook itself. Routed workflow skills (`interrogate`, `swarm`) set their own brief and role. Respect them.

**Defaults for every `delegate_task` call.** `mode: "async"`, only the tools granted for the role (a read-only child gets "inspect only, change no file" in its brief), file pointers not inlined context, and an explicit `target` per role. `/setup-pstack` writes the model sheet, whose per-role lines override the defaults below and the role models in the routed skills (`arena`, `swarm`, `interrogate`). A role with no line keeps its default. A line of `inherit-parent` or `auto` runs the role on the parent model, so omit `target`. Each code playbook reads its own line (`feature, refactoring`, `bug-fix`, `perf-issue`, or `hillclimb`), prose and judgment read `judgment and prose`, and trivial mechanical edits read `swarm workers`. If the model sheet has no `# defaults: 3` line, an older setup wrote it. Keep honoring its lines, and tell the user once per session to rerun `/setup-pstack`.

- Code, prose, and judgment: each role's entry in [Models](#models).
- Trivial mechanical edits: the `swarm workers` entry in the **swarm** skill's Models section.
- Diverse review and design panels: one runner each on the panel entries in the **arena** skill's Models section.

**Fable 5.2 is an exception.** It runs outside a panel only when the user named it for this task or two Opus 5.5 xhigh runs of the same brief failed its check. Say which. Difficulty alone never qualifies.

**Match the model to the job.** Start from the role's line or default, keep its family, and set the level the job needs with the entry's reasoning option (`effort` on Claude, `reasoningEffort` on Codex and Grok, `thought_level` on Antigravity). The `/setup-pstack` budget sets each role's starting level. Panel seats keep their listed level. Raise any other role one step, up to xhigh, for the hardest or subtlest work, lower it one step for judgment, and two or more steps for routine work. No role runs above xhigh. Opus 5.5 runs at standard speed, so leave out `fastMode`, which on T3 is a priced fast mode. Verification always runs on the `swarm workers` entry (default in the **swarm** skill's Models section). A Gemini seat runs at an `xhigh` reasoning level unless its line names another level. If `delegate_task` rejects an entry, never pass it again. Fall back to the role's line or default, then the calling skill's fallback, then another target of the same family from `orchestrator_capabilities`, then omit `target`. Say so.

You own every subagent's work. Review the diff and write your own summary. A second opinion is the same prompt on another vendor's model.

**Fresh subagents by default.** Give a fix round, a follow-up, a retry, or the next queue item to a fresh subagent with the original brief, every later directive, and the prior agent's report and branch. Send a message to a child only while it is still running. Once its turn ends, its registration ends too, and every tool call it makes fails. Its checkout and branch stay for the replacement. **Stop the abandoned agent first, and confirm it stopped,** when its writes could overlap its replacement's, in the same worktree or the same files. Autopilot-full must also wait for termination before replacement. A child whose turn completed can still have live work, and it can keep editing after a fresh agent takes its role. `task_cancel` it, which also stops the tasks it delegated, and read `task_status` until the task is terminal with no `hasPendingChildRuns`. A claim about the working tree that `git status` contradicts means it is still running.

### Dispatch on T3

Follow [Project layout](#project-layout) for the source branch. Start each desktop brief with the standalone worker command from Task continuity. Tell the worker to use the returned home and read `<plugin root>/skills/poteto-mode/worker.md` in its own host plugin.

Every subagent is a `delegate_task` call from the chat that runs the playbook, same model family included, so every child shows up in T3. When you are a `delegate_task` child, you are a leaf. Do the work yourself, and start no subagent unless your brief names one. Give each call its own `clientRequestId`, stable across retries of that call, and keep each returned `taskId`. A child's completion wakes this thread, so end the turn instead of polling, and call `task_status` only when a result is needed mid-turn. `task_cancel` stops a child, and `task_status` confirms it stopped. A child gets only its brief, never your context, so pass absolute paths. `<plugin root>` is the absolute path of the directory that holds this plugin's `skills/` and `agents/`. A persona (`poteto-agent`, `comment-sicko`, `thermo-nuclear-review-subagent`, `thermo-nuclear-code-quality-review-subagent`) is a brief whose next line after the worker.md pointer is "Read `<plugin root>/agents/<name>.md` in full and act as it says", and a `poteto-agent` brief also names the absolute path to `skills/poteto-mode/SKILL.md`. Where a skill says a brief opens with a persona's read, registration comes first, then the worker.md pointer.

Registration gives each local worker its own home. Name the required base and any unpublished work in the brief. Transfer uncommitted changes through a reviewed patch. Require the final home, branch and HEAD. Follow Worktree cleanup for disposal. A research delegate no role names omits `target`, so it runs on the parent model. A model's family is the first segment of its ID's last `/` part, such as `claude`, `gpt`, or `gemini`, whatever provider instance serves it, except that Fable (`claude-fable-*`) is its own family, and your own family is the one in `orchestrator_capabilities`' `inheritedModel`. A rejected target runs on another target of the same family from `orchestrator_capabilities`, and you say so. `orchestrator_capabilities` lists a short set of models per provider, and its `search` finds the others. A required review with no reviewer from another family stays `BLOCKED: independent review`.

**A review gate stays closed when no independent reviewer can run.** A reviewer child that fails or is interrupted gets a fresh `delegate_task` in its place. Keep the results of reviewers that finished. Never count your own review, passing tests, or CI as the independent verdict. While the gate is blocked, record `BLOCKED: independent review` in the todolist, keep merge-ready and shipping closed, and report which reviewers ran and which are missing. Work that doesn't depend on the review continues. A fan-out run only to explore may fall back to one labelled sequential pass.

**End a turn only when every unblocked unit has a child or a recorded wake.** A child's completion wakes this thread, so once no child runs, only the user, a `watch_pull_request` watch, a `schedule_task` bound to this thread, or a `t3_background_wait` shell wakes it. Before you end a turn, start a `delegate_task` child for every unblocked unit, or note in the todolist or tracker why it waits and what will wake this thread for it. A turn that leaves an unblocked unit waiting on the user alone is a stop. Report it to the user as a stop, never as a finished round.

End every reply that ran a playbook with a dispatch ledger: one line per delegated step, naming the role and the `providerInstanceId/model` it ran on, or the reason it remains blocked.

## Models

Role defaults on T3, stamped from `plugins/pstack/models.json`. A role line in the model sheet overrides each one. The sheet is `~/.config/t3-pstack/models.md` (`$XDG_CONFIG_HOME/t3-pstack/models.md` when that is set), one per machine, and `/setup-pstack` writes it. When it is missing, read `t3-pstack-models.md` in the host's config directory (`$CLAUDE_CONFIG_DIR` or `~/.claude` on Claude Code, `$CODEX_HOME` or `~/.codex` on Codex). An entry is `<providerInstanceId>/<modelId>` plus `<optionId>=<value>` pairs, and it maps onto `delegate_task`'s `target`, with the provider instance as `providerInstanceId`, the model as `model`, and the pairs as `options`. It splits at its first `/`, so a model ID with its own `/`, such as OpenCode's `<provider>/<model>`, is written whole after it. Option IDs differ per provider, so take them from `orchestrator_capabilities`. `inherit-parent` or `auto` omits `target`.

- feature, refactoring: `claudeAgent/claude-opus-5-5 effort=xhigh`
- bug-fix: `claudeAgent/claude-opus-5-5 effort=xhigh`
- perf-issue: `claudeAgent/claude-opus-5-5 effort=xhigh`
- hillclimb: `claudeAgent/claude-opus-5-5 effort=xhigh`
- judgment and prose: `claudeAgent/claude-opus-5-5 effort=xhigh`
