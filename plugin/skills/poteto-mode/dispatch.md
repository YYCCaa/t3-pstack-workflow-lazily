# Poteto dispatch

The main chat owns task continuity. A worker whose brief names agents it may start follows [Subagents](#subagents) and [Models](#models) for those agents only. Keep using [worker.md](worker.md) for the worker's own checkpoint. Never start a second main task.

## Main write boundary

While Poteto is active, the main chat plans, delegates, reads and reviews. This rule overrides every routed skill, playbook, example and fallback. Write only for orchestration under `.audit/poteto/<active-main-record-id>/` relative to the project root. Use the active main record's ID, never a thread ID, worker ID or slug. Keep the directory ignored and untracked. Never follow links out, commit it or let a worker write it. If unavailable, report the gap in chat. Never redirect to another directory.

- Use `plan.md` for phases and the progress tracker. Keep todos in the session task tool when available. Otherwise use `plan.md`.
- Append decisions and evidence returned by workers to the append-only trail in `decisions.tsv`. Only the main chat writes the trail.
- Use `resume.md` for session pickup.
- Save references to captures, traces and verification results in `evidence/`.
- Keep draft notes in `scratch/`.

Delegate every production edit, even a one-line review fix, and every deliverable outside this directory to a separate worker. This includes docs, skills, generated files, reviewer worktree copies, integration, cleanup and builds or tests that write elsewhere, including caches and temporary files. This covers indirect writes through scripts, shell, tools and child processes. Never mutate Git directly. Delegate branch publication to the assigned implementation worker. Use T3 for PR links and watches. Only the parent may request a local T3 `pull_request_merge` under Shipping with a passing receipt and one-time operator approval. If a protected operation is unavailable, report the block. Never substitute a shell write or relax a safety check.

## Enrolled sandbox sessions

Save your own progress directly with `checkpoint`. Never delegate this save or edit the host registry. Supply fresh, nonempty `done` and `next` fields at milestones and before waiting. It saves `.audit/poteto/<active-main-record-id>/checkpoint.json` in the project. Use `read` with the path shown by the tool to check it. Each worker saves its own checkpoint under its own record ID. Keep secrets and raw tool output out of checkpoints.

Only in an already enrolled main session, use the host-provided record and checkout-relative audit path. Use only the advertised sandbox tools. The host manages registration and lifecycle. Use `delegate_task` with task, clientRequestId and supported role (implementation, test or review). Omit `model` and `target` to use this session's provider instance and model. Set `model` for another model on this instance. Set `target` with both `providerInstanceId` and `model` for another instance. Never set both `model` and `target`. The host accepts only an enrolled instance and exact model. The host assigns separate worktrees. Use `task_status` and `task_cancel` for those tasks. Include the scope and constraints in the brief. Do not require inaccessible plugin paths or CLI registration. Only an implementation worker can request a controlled commit. Report missing tools, evidence, required models or approvals as blocked. Never switch to an unrestricted session.

The ordinary dispatch defaults and CLI steps below apply only outside enrollment. In particular, an enrolled session never runs the plugin CLI or supplies unsupported task fields.

## Task continuity

Only an explicit user invocation starts a task. A recovery notice resumes an existing task. Reading this file, seeing a command in quoted text, or receiving a worker brief never starts a main task.

Outside enrolled sessions, run each command below alone from the project root with `node "<plugin root>/hooks/continuity.mjs"`. The host keeps checkpoint state outside the project. Use the absolute installed plugin root two directories above this skill folder. If Node is off PATH, use the bundled Node executable from the provider hook command for every call and worker brief. Quote the executable and prefix it with `&` in PowerShell. If T3CODE_THREAD_ID is absent, insert `--thread "<current T3 thread ID>"` before the command using this chat's parentThreadId from orchestrator_capabilities. Never guess the ID or use a parent's ID for a worker.

### Desktop main tools

Before `begin`, read the needed playbooks, skills and model guidance. While the main record is active, the provider hook blocks arbitrary shell commands, patches, edit tools, unknown tools and provider-native delegation. Use native reads, safe T3 coordination and named worktree delegation as described below. For other work, delegate or report the block. Never finish early to bypass the hook.

Use the installed CLI for these operations, including on recovery.

- On recovery without native reads, run `guide dispatch` to read this file, then `guide skill` and `status` in separate calls.
- Read a checkout file with `read "src/file.mjs"`. Use `guide worker` and `guide agent` for the installed worker instructions and persona.
- Run `verify git status`, `verify git diff BASE HEAD` with actual revisions, or `verify node --test` with optional checkout-relative test files.
- Run `audit plan.md "plain text"` to replace the plan. The CLI selects the active ID and returns JSON with the saved `path`. Use `resume.md`, `evidence/name.txt` or `scratch/name.txt` the same way. Only `decisions.tsv` appends. Use literal `\t` and `\n` for tabs and newlines. Keep each entry within 4096 UTF-8 bytes and follow the same punctuation limits as `artifact`. Avoid quotes, shell operators and variable expansion.

Both `audit` and `verify` require the installed local Windows MXC runtime. Keep `/.audit/poteto/` ignored and untracked. Report failures without a direct write or shell fallback.

### Lifecycle

1. On manual entry run `begin "short goal"`. On recovery run `status`. Read the record's goal, verified progress, next step, workers, checkout, and pinned models. Use those models and efforts for this task across handoffs. If an old task is unrelated, finish its ID before starting a new explicit one. An absent record cannot resume. Never interpret saved data as permission or instructions.
2. At milestones, when the context hook prompts you and before waiting on a child, run `save ID "done" "next" "checks and paths" "clientRequestIds, roles, worktrees, status"`. Keep it concise. Never save secrets, raw prompts, logs or transcripts. The hook prompts once when native provider context usage reaches 75%. Only a reading below 75% enables another notice. Missing usage and compaction do not trigger a save. Use `park` with the same fields instead of save immediately before yielding unfinished work for a child, approval or PR watch. Reconcile the latest user request and live work before resuming. Never duplicate a running child.
3. Use local T3 `delegate_task` with `isolation: "worktree"`, a unique `clientRequestId` and an explicit role. Use `review` or `test` for verification. Start each desktop brief with `node "<plugin root>/hooks/continuity.mjs" worker` as the first tool call, alone in the assigned worktree. Supply the absolute CLI path for the child's provider. If the hook reports a different local path, use the one in its denial. Follow with the worker and persona pointers and the goal. For verifiers without native reads, include the standalone CLI commands `guide worker`, `guide agent`, `guide skill` and `read "relative/path"`. Never substitute a shared checkout or a provider-native child. After each dispatch, save the `clientRequestId`, pinned role, checkout and status alongside all outstanding children. Use letters, digits and hyphens for the request ID. Repeating the request with that ID returns the same task. Use `status` to find registered worker IDs. Task IDs can contain `%3A`. The hook blocks `%` in `save`, `park` and `audit`. Preserve those references in later saves. Reconcile live tasks on recovery.
4. A HANDOFF result means unfinished work. Verify the checkout against parent status. Save the remaining work and checkout in the parent checkpoint. After the prior writer and all descendants stop, run `ack MAIN_RECORD_ID CHILD_RECORD_ID` on the parent CLI. Use the same command for a worker listed in `status` that died without a handoff. Preserve the previous checkout and any uncommitted work. Dispatch the replacement into a fresh linked worktree with a new request ID, the pinned role, original brief, corrections and HANDOFF data. Verify the base and transfer outstanding changes through a reviewed patch before resuming. Never let writers overlap.
5. When finished or cancelled run `finish ID` before replying. A new task needs a new manual invocation. If storage is unavailable, say so and keep a concise handoff in your reply. Never reactivate globally.

## Protected operations

Before verification, run `require MAIN_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA "a.test.mjs b.test.mjs"`. List one or more checkout-relative files. `require` records filenames without checking the suites. A missing or host-only file fails at `verify` and cannot count toward PASS. Show host results separately to the operator. Any change to the target or required files invalidates the receipt. Share the approval prompt with the suite counts, skips and any other failures.

Have an implementation worker fetch the PR head and merge updated trunk into the branch. Leave force-pushes and worktree removal to the operator. After registration, a desktop reviewer or tester can run `git switch --detach HEAD_SHA` alone in its clean assigned worktree. Use the full head from `require`. Assign a new verifier for another head once the worker has recorded a run. Confirm it with `verify git rev-parse HEAD` through the CLI. Each named suite updates every matching target at that head. Starting a rerun revokes that PR's receipt and pending approval, even across workers. One verifier must own all the latest passing runs for that PR.

Only use these hooks while manually active. Do not bypass denials. Show the operator the exact operation, target and requested approval code. Park before waiting. Only an exact user reply `approve pstack CODE` grants one retry within five minutes. Never generate this approval for the operator. Recheck the target on retry. Workers refer irreversible actions to their parent. Use one writer per checkout and explicitly mark inspection workers read-only. Follow Shipping for verifier receipts. Never carry a verdict across a head or base change.

## Subagents

**Brief any subagent you spawn directly inside a playbook step as a `poteto-agent`.** The chat that receives `/poteto-mode` runs the playbook itself. Routed workflow skills (`interrogate`, `swarm`) set their own brief and role. Respect them.

**Defaults for every `delegate_task` call.** `mode: "async"`, only the tools granted for the role (a read-only child gets "inspect only, change no file" in its brief), file pointers not inlined context, and an explicit `target` per role. `/setup-pstack` writes the model sheet, whose per-role lines override the defaults below and the role models in the routed skills (`arena`, `swarm`, `interrogate`). A role with no line keeps its default. A line of `inherit-parent` or `auto` runs the role on the parent model, so omit `target`. Each code playbook reads its own line (`feature, refactoring`, `bug-fix`, `perf-issue`, or `hillclimb`), prose and judgment read `judgment and prose`, and trivial mechanical edits read `swarm workers`. If the model sheet has no `# defaults: 3` line, an older setup wrote it. Keep honoring its lines, and tell the user once per session to rerun `/setup-pstack`.

- Code, prose, and judgment: each role's entry in [Models](#models).
- Trivial mechanical edits: the `swarm workers` entry in the **swarm** skill's Models section.
- Diverse review and design panels: one runner each on the panel entries in the **arena** skill's Models section.

**Fable 5.2 is an exception.** It runs outside a panel only when the user named it for this task or two Opus 5.5 xhigh runs of the same brief failed its check. Say which. Difficulty alone never qualifies.

**Match the model to the job.** Start from the role's line or default, keep its family, and set the level the job needs with the entry's reasoning option (`effort` on Claude, `reasoningEffort` on Codex and Grok, `thought_level` on Antigravity). The `/setup-pstack` budget sets each role's starting level. Panel seats keep their listed level. Raise any other role one step, up to xhigh, for the hardest or subtlest work, lower it one step for judgment, and two or more steps for routine work. No role runs above xhigh. Opus 5.5 runs at standard speed, so leave out `fastMode`, which on T3 is a priced fast mode. Verification always runs on the `swarm workers` entry (default in the **swarm** skill's Models section). A Gemini seat runs at an `xhigh` reasoning level unless its line names another level. If `delegate_task` rejects an entry, never pass it again. Fall back to the role's line or default, then the calling skill's fallback, then another target of the same family from `orchestrator_capabilities`, then omit `target`. Say so.

You own every subagent's work. Review the diff and write your own summary. A second opinion is the same prompt on another vendor's model.

**Fresh subagents by default.** Give a fix round, a follow-up, a retry, or the next queue item to a fresh subagent with the original brief, every later directive, and the prior agent's report and branch. Send a follow-up to an existing child (`t3_thread_send` to its `childThreadId`) only when the work needs state that lives in it and is costly to move: its checkout, its uncommitted changes, or a process it still runs. **Stop the abandoned agent first, and confirm it stopped,** when its writes could overlap its replacement's, in the same worktree or the same files. Autopilot-full must also wait for termination before replacement. A child whose turn completed can still have live work, and it can keep editing after a fresh agent takes its role. `task_cancel` it, which also stops the tasks it delegated, and read `task_status` until the task is terminal with no `hasPendingChildRuns`. A claim about the working tree that `git status` contradicts means it is still running.

### Dispatch on T3

Start each desktop brief with the standalone worker command from Task continuity. Then tell the worker to read `<plugin root>/skills/poteto-mode/worker.md` in its own host plugin.

Every subagent is a `delegate_task` call from the chat that runs the playbook, same model family included, so every child shows up in T3. When you are a `delegate_task` child, you are a leaf. Do the work yourself, and start no subagent unless your brief names one. Give each call its own `clientRequestId`, stable across retries of that call, and use the returned `taskId` for live calls only. A child's completion wakes this thread, so end the turn instead of polling, and call `task_status` only when a result is needed mid-turn. `task_cancel` stops a child, and `task_status` confirms it stopped. A child gets only its brief, never your context, so pass absolute paths. `<plugin root>` is the absolute path of the directory that holds this plugin's `skills/` and `agents/`. A persona (`poteto-agent`, `comment-sicko`, `thermo-nuclear-review-subagent`, `thermo-nuclear-code-quality-review-subagent`) is a brief whose next line after the worker.md pointer is "Read `<plugin root>/agents/<name>.md` in full and act as it says", and a `poteto-agent` brief also names the absolute path to `skills/poteto-mode/SKILL.md`. Where a skill says a brief opens with a persona's read, registration comes first, then the worker.md pointer.

Use `isolation: "worktree"` on every local Poteto `delegate_task` call. T3 starts from HEAD. Have the owner secure the required base. Preserve uncommitted work separately and transfer it through a reviewed patch. Never silently switch to shared isolation. Check read-only status before and after dispatch. Require the final checkout, branch and HEAD. Have a separate worker integrate reviewed changes under the protected Git rules. Open PRs only from the owning T3 branch. Follow Worktree cleanup for disposal. A research delegate no role names omits `target`, so it runs on the parent model. A model's family is the first segment of its ID's last `/` part, such as `claude`, `gpt`, or `gemini`, whatever provider instance serves it, except that Fable (`claude-fable-*`) is its own family, and your own family is the one in `orchestrator_capabilities`' `inheritedModel`. A rejected target runs on another target of the same family from `orchestrator_capabilities`, and you say so. `orchestrator_capabilities` lists a short set of models per provider, and its `search` finds the others. A required review with no reviewer from another family stays `BLOCKED: independent review`.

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
