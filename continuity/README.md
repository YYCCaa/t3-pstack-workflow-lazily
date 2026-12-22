# Poteto continuity for T3 Code

This local customization targets the three pstack 3.1.2 installations on this Windows machine. Use Node 22.24 or later. T3 Code 0.1.16 loads the registration code through the existing provider hooks on the ordinary desktop connection. No extra pairing or login command is needed for registration.

## Start a task

| T3 provider | Command |
| --- | --- |
| Codex | `$t3-pstack:poteto-mode` |
| Claude Code | `/t3-pstack:poteto-mode` |
| Gemini via Antigravity | `/poteto-mode` |

Include the goal after the command. The main chat reads `skills/poteto-mode/SKILL.md` and `dispatch.md` to start or resume a record and pin the model sheet. The hooks never create tasks from prompt text. An ordinary chat with no active record gets no continuity instructions.

Each `poteto-agent` reads `worker.md`, its persona, and the shared `SKILL.md`. Only a brief that explicitly names agents the worker may start sends it to `dispatch.md`. Its own checkpoints still follow `worker.md`.

## Active desktop main chat

Read the needed skills, playbooks and model guidance before `begin`. While the main record is active, the pre-tool hook denies calls by default. It blocks arbitrary shell commands, patches, edits, unknown tools and provider-native delegation. Use native reads, safe T3 coordination and [named worktree workers](#registration) for production changes and deliverables. Ordinary desktop chats without an active main record keep their existing behavior.

On recovery without native reads, use the following commands in order to reload the main instructions, shared skill and task record. Run each command separately.

```text
node "<absolute plugin root>/hooks/continuity.mjs" guide dispatch
node "<absolute plugin root>/hooks/continuity.mjs" guide skill
node "<absolute plugin root>/hooks/continuity.mjs" status
```

Run each command alone from the project root using the installed provider's absolute plugin path. The [guide and file reads](#desktop-reads) also work here. Substitute actual revisions for `BASE` and `HEAD`. Test filenames are optional.

```text
node "<absolute plugin root>/hooks/continuity.mjs" read "src/file.mjs"
node "<absolute plugin root>/hooks/continuity.mjs" verify git status
node "<absolute plugin root>/hooks/continuity.mjs" verify git diff BASE HEAD
node "<absolute plugin root>/hooks/continuity.mjs" verify node --test test/example.test.mjs
node "<absolute plugin root>/hooks/continuity.mjs" audit plan.md "Read the diff\nRun the tests"
node "<absolute plugin root>/hooks/continuity.mjs" audit decisions.tsv "ts\tphase\tdecision\twhy\tevidence\tresult"
```

Both `verify` and `audit` require the installed local Windows MXC runtime. Keep `/.audit/poteto/` ignored and untracked. The CLI selects `.audit/poteto/<active-main-record-id>/` automatically and returns JSON with a `path` field. It appends to `decisions.tsv` and replaces `plan.md`, `resume.md`, `evidence/name.txt` or `scratch/name.txt`. Use literal `\n` and `\t` for newlines and tabs. Each call accepts up to 4096 UTF-8 bytes of plain text with the same punctuation restrictions as [verification artifacts](#desktop-verification-artifacts). Report failures without falling back to shell writes. Lifecycle commands and private checkpoints remain separate.

The hook checks calls the provider reports. MXC isolates the selected commands. It does not isolate the whole desktop session. The separate [sandbox](../sandbox/README.md#project-checkpoints) is opt-in. Every enrolled session uses `checkpoint` to save progress in the original project's ignored `.audit/poteto/<record-id>/checkpoint.json`. Even workers in separate worktrees use the original project, each with a distinct record ID. The private registry retains recovery and ownership state. Enrolled sessions cannot use the ordinary CLI lifecycle or publish from the main chat.

## What carries over

Checkpoints belong to a single T3 thread on this machine. The hooks use the T3 thread ID or a matching active provider session in T3's read-only local database. Another thread in the same directory cannot resume the task by opening the folder. A portable handoff to another machine does not transfer the local record.

The agent saves its goal, progress, next action and checks. It records each child’s `clientRequestId`, role and checkout immediately after dispatch and checks for outstanding work on recovery. Workers register their assigned checkout by absolute path. Hooks record the Git branch and HEAD when context usage crosses the threshold. They do not copy transcripts, stash edits or make commits. The worker's checkout must remain available.

At 75% context usage, the hook asks the main chat to save a checkpoint or the worker to hand off. Each task gets one notice until a native reading falls below 75%. Missing or invalid usage leaves the last state unchanged and never blocks a tool. T3 estimates, tool counts and compaction do not trigger notices.

| Provider | Source and limits |
| --- | --- |
| Codex | After a tool call, the rollout's latest `token_count` gives the context window and last request total. A newer matching `token_usage_record` supplies the total if it arrives first. |
| Claude Code | After a tool call, the hook adds the latest assistant input, cache creation and cache read tokens. It needs `CLAUDE_CODE_MAX_CONTEXT_TOKENS` or a fresh Claude Code catalog entry for that exact model. |
| Antigravity | Before an invocation, the hook reads the latest `gen_metadata` row in the conversation's SQLite database. It expects the context window metadata format used by `agy` 1.6.1. |

Codex and Claude Code search only the last 1 MiB of the session transcript. A compaction boundary can leave usage unknown until the next report. Enrolled sandbox sessions use manual checkpoints at milestones.

A worker returns a HANDOFF report with the remaining work. The parent verifies the checkout and dispatches a fresh worker with that report after the old writer stops. This requires the agents to follow the installed instructions. A hook cannot start a T3 worker itself. A sudden crash can lose progress since the last save.

The agent parks an unfinished task before yielding. Recovery hooks prompt it to read the checkpoint, check the latest user request and resume with the saved model sheet. Completion closes the record. Stop closes a record only when T3 confirms there are no pending children, the record is unparked and no approval, child registration or handoff is outstanding. A failed database lookup keeps the checkpoint. Codex interrupts and explicit clear events reset activation. Ordinary records expire after seven days without an update. Pending handoffs remain available until acknowledgement. Expiry makes the record inactive. It does not erase the stored data.

## The gate

The pre-tool hook checks the T3 identity, current assignment and checkout lease for calls it receives.

```text
tool call -> T3 thread
   |
   |-- no record, not a local T3 child ------> pass, unrelated chat
   |-- delegated local T3 child ------------> verify assignment and require registration
   |-- status save park handoff finish ----> pass, if it is the whole command
   |-- cancelled, handed off, orphaned ----> stop
   |-- active desktop main ----------------> allow only recognized main operations
   |-- write without the current lease ----> stop
   '-- destructive ------------------------> stop
```

### Registration

After Windows setup, ordinary local T3 chats and Poteto main tasks dispatch workers with `delegate_task`, an explicit role, a unique `clientRequestId` and `isolation: "worktree"`. Start the brief with `node "<absolute plugin root>/hooks/continuity.mjs" worker`. Run it alone in the assigned worktree before other tools. Use the CLI path for the worker's own provider. Registration takes no arguments and returns the same ID on retry. In Poteto mode, parent `status` lists the worker ID, T3 assignment, role, checkout and generation.

If Node is off PATH, use the exact executable and CLI paths from the hook's registration message. Keep the same command prefix for each subsequent call.

```powershell
& "<absolute path to node.exe>" "<absolute plugin root>/hooks/continuity.mjs" worker
```

```bash
"<absolute path to node.exe>" "<absolute plugin root>/hooks/continuity.mjs" worker
```

The hook matches the parent tool input to T3's assignment, child thread, provider and run. It checks the active Poteto parent record when present. Otherwise it verifies the user-created parent thread and project root in T3. Ordinary registration leaves the parent outside Poteto mode. It verifies the linked Git worktree against the parent repository. Only writers acquire a write lease. Missing or conflicting roles, shared checkouts, nested workers and stale assignments fail the check. A later user turn in a completed child chat returns it to ordinary use.

The `review` and `test` roles register as read-only auditors and testers. The same restrictions cover legacy reviewers, auditors, testers and verifiers. They can read through native tools, report results and use standalone continuity commands. Shell inspections, edits, patches and delegation are blocked. A registered desktop reviewer or tester can run `git switch --detach HEAD_SHA` alone in a clean assigned worktree for a head the parent required.

### Desktop reads

An active desktop main chat or registered verifier can run each command alone without a native file reader. The first three print the installed worker instructions, persona and skill.

```text
node "<absolute plugin root>/hooks/continuity.mjs" guide worker
node "<absolute plugin root>/hooks/continuity.mjs" guide agent
node "<absolute plugin root>/hooks/continuity.mjs" guide skill
node "<absolute plugin root>/hooks/continuity.mjs" read "src/file.mjs"
```

`read` prints a single regular file from the assigned checkout. Use a relative path. Links, junctions, Git metadata, device names, alternate data streams and shell commands are blocked.

### Desktop checks

After Windows setup, a registered review or test worker can run these standalone commands in the original desktop environment. Use the same executable and plugin path as registration.

```text
node "<absolute plugin root>/hooks/continuity.mjs" verify git diff origin/main HEAD
node "<absolute plugin root>/hooks/continuity.mjs" verify git show HEAD
node "<absolute plugin root>/hooks/continuity.mjs" verify node --test
```

Supported Git commands are `diff`, `show`, `status`, `log`, `rev-parse` and `ls-files`. Use simple literal arguments. Node accepts optional relative test filenames. Mark the first line of each test with `// test-environment: mxc` or `// test-environment: host`. `verify` checks each named file for a host-only declaration. With bare `node --test`, it checks only `*.test.mjs` files outside `.git` and `node_modules`. Node can discover other filenames. Files without a declaration in other repositories still run. MXC mounts the checkout and Git data read-only, blocks networking and discards the private scratch directory after each command. Checkouts with links or unsupported files fail closed. Pairing is unnecessary.

### Desktop verification artifacts

From the assigned worktree root, a registered T3 review or test worker can add one new text file per command.

```text
node "<absolute plugin root>/hooks/continuity.mjs" artifact report.txt "Checks passed"
```

Run the command alone. Use a simple filename like `report.txt` and up to 4096 UTF-8 bytes of single-line text. Avoid quotes, shell operators and variable expansion. The CLI rechecks the live assignment and invokes the installed Windows Worker Sandbox release. MXC creates the file under the original project and returns its path. If the runtime is unavailable, report the failure. There is no direct write fallback. Enrolled sessions use the `artifact({name,text})` tool.

### Windows sandbox registration

The [Windows sandbox implementation](../sandbox/README.md) uses a separate host-only registration API before provider launch. Desktop hooks check registration, checkout ownership and tool access. Use the sandbox backend for general command isolation.

`store(root, childThread).registerSandbox(assignment)` expects an authenticated dispatcher to verify the linked worktree and supply its canonical path. The method trusts its caller. It has no CLI command.

| Field | Meaning |
| --- | --- |
| `parentThread`, `parentId` | Thread and record ID of the active main task that owns its checkout |
| `assignmentId` | T3 task ID |
| `role`, `goal` | One of `implementation`, `tester`, or `auditor`, plus the assigned work |
| `cwd`, `generation` | Separate checkout and next lease generation, starting at 1 |
| `policyVersion` | Identifier of the policy the host must enforce |

The parent sees each reservation in `workers(parentId)`. An identical retry returns the existing pending record while its lease remains valid. A lease with a matching registration in progress can restore a missing record after a crash. Changed assignments and stale generations fail.

**Pending workers cannot use tools.** The provider hooks leave the reservation in place on stop or interrupt. The host probes MXC before activation, binds each provider session and calls `sandboxCall` for ownership and checkpoint checks. Run `node --test continuity/sandbox.test.mjs` from the project root to check registration and hook denials with temporary Git worktrees.

### Checkout lease

Each checkout has a lease file that names its last writer, with the T3 thread, parent record, worker record and a generation number. Finishing or acknowledging a record does not release the lease.

```text
parent writes      worker registers       worker finished,        parent writes again,
                                          T3 proves it stopped    or a replacement registers
generation 1  -->  generation 2      -->  still generation 2 -->  generation 3
```

Before takeover, T3 must show terminal runs and tool calls, idle providers with no pending background tasks, and completed child records throughout the writer's descendant tree. A provider-native child can have only a completed child record. Each app-owned child needs its own run and provider evidence. Missing evidence and unknown statuses block takeover.

The lease must match the writer's thread, record, parent, checkout and generation. Losing the lease blocks further writes. Read-only workers can share the checkout, inspect files and report results. They cannot edit or delegate. The parent can still inspect the checkout and coordinate workers while it is leased.

### Manual checkpoints

You can save progress at milestones even when native usage is unavailable. A save leaves the context notice state unchanged. Write the progress and next action in any language. The CLI rejects blanks and placeholders such as `none`, `tbd` and `wip`. Update the progress, next action, checks or workers before saving again. The command must stand alone. Use the installed CLI path. In main and read-only worker commands, use plain double-quoted text. Avoid single quotes, curly quotes, backticks and `! $ % ; & | < > ^`. Save the `clientRequestId` because T3 task IDs can contain `%3A`. Repeat the same request ID to recover the task. Run `status` to see registered worker IDs.

## Protected operations

For active Poteto tasks, the hook blocks recognized destructive commands, patch deletions, forced pushes and worktree removal for every role. Only the main chat can request approval for a verified T3 merge. Review the repository, PR, head and test results. To authorize one retry, reply in the parent thread with exactly `approve pstack CODE` within five minutes. A changed request replaces the pending code.

Desktop workers cannot start provider-native subagents.

This hook can inspect only the tool names and arguments the provider supplies. It cannot enforce policy inside arbitrary scripts, shell aliases, external terminals or tools the host omits. If neither the environment nor T3 identifies a thread, the hook cannot map a call to a record. Once the thread is known, missing assignment evidence blocks registered workers. The lease check runs before a tool starts. It cannot stop a command that is already running, such as the parent's own background shell. A process with access to your account can change the plugin or its state. Keep host permissions and branch protection enabled.

### Worker ownership and handoffs

Each writer registers the real checkout root under a lock. For older assignments where the parent lent its checkout, its edit tools stay blocked until T3 shows that the worker and its children stopped. T3 supplies the role for desktop registration. An interrupted parent revokes worker recovery, saves and guarded tool use. Stop any already running processes before replacement.

A worker runs `handoff ID DONE NEXT EVIDENCE` to freeze its checkpoint. In the parent thread, run `status` to retrieve pending handoffs. Save the remaining work in the parent checkpoint, confirm the previous writer stopped, then run `ack MAIN_RECORD_ID CHILD_RECORD_ID`. The parent can now assign the checkout to a replacement. `status` also lists unfinished workers. If one died without a handoff, the same `ack` closes its record once T3 shows that it stopped.

### Git and PR checks

- Leave force-pushes and worktree removal to the operator. The guard blocks both for every role. Check ignored files, merge ancestry, reflogs and pinned chats before recommending cleanup.
- Have the implementation worker fetch trunk, merge it into the branch and push normally.
- Before verification, run `require MAIN_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA "a.test.mjs b.test.mjs"`. List one or more checkout-relative files. `require` records filenames without checking the suites. A missing or host-only file fails at `verify` and cannot count toward PASS. Show host results separately to the operator. A change to the repository, PR, destination, head, base or file list requires fresh runs. Repeat the same command to keep the receipt.
- Delegate `review` or `test` in a separate clean worktree at that head. Run `verify node --test a.test.mjs b.test.mjs` with the files the parent required. A bare run or an inspection records no evidence. Each file updates every target requiring it at that head. Starting a run replaces the last result across all verifiers and revokes that PR’s receipt and pending approval, even on interruption. Each required file must exit zero with a readable summary, at least one pass and no failures. Report skips and any other failures.
- Before finishing, the registered worker runs `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS`. PASS and PASS+NOTES require this worker to own every latest passing run. FAIL needs no runs. The approval prompt shows the PR, head, required counts, skips and other failing files.
- Only the parent can request T3's local `pull_request_merge` with an explicit `repository`, PR `number`, `method: "squash"` and `expectedHeadSha`. Omit `auto`, `stack` and `environmentId`. Each attempt checks the origin, receipt, local commits and live GitHub PR through `gh pr view`. The operator must authorize the exact request before retry. Keep required checks enabled because the base can change after the read.
- The GitHub watcher uses Bun and authenticated GitHub CLI. Pass `--expected-base TRUNK` with `--queued-stack`. A queue can complete only when each PR reports a merge commit and timestamp on that branch. A missing CLI, unsupported forge or unavailable check is a reason to stop.

## Check or restore the installation

Run these commands from the project root. The host preparation tests stage copies of the original plugins from the installer backup. Set `PSTACK_ORIGINALS` to another folder containing the original `codex`, `claude` and `antigravity` directories if needed. The installer verifies the known pre-installation files and refuses unknown changes. The upstream installer can replace custom hooks and its stock diagnostic can flag them as modified.

```powershell
node --test continuity/*.test.mjs
node continuity/install.mjs check
```

To restore the previous manual-only plugins, run `node continuity/install.mjs restore`. To reapply this version to the known originals, run `node continuity/install.mjs install`. Neither command changes the model sheet. The backup path is in `~/.config/t3-pstack/continuity-install.json`.

## Inspect or close a stale checkpoint

Checkpoints live under `~/.local/state/t3-pstack/continuity`. Keep secrets out of them. In the relevant T3 thread's shell, use the Codex copy of the shared CLI.

```powershell
node "C:/Users/Administrator/.codex/plugins/cache/t3-pstack/t3-pstack/3.1.2/hooks/continuity.mjs" status
```

To close a stale task, replace `status` with `finish <record-id>` using the ID from status. If the shell lacks a thread ID, put `--thread <T3-thread-id>` before the command. A record ID and a T3 thread ID are different.

If T3 no longer has the last writer's thread, nothing can prove that it stopped and its checkout stays leased. Confirm yourself that nothing is running there. Then remove the `.lease` file in the checkpoint folder whose `cwd` names that checkout.
