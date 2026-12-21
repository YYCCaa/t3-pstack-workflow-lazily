# Poteto continuity for T3 Code

This local customization targets the three pstack 3.1.2 installations on this Windows machine. Use Node 22.24 or later. On the ordinary T3 Code 0.1.16 desktop connection, workers register through the continuity CLI. No extra pairing or login command is needed.

## Start a task

| T3 provider | Command |
| --- | --- |
| Codex | `$t3-pstack:poteto-mode` |
| Claude Code | `/t3-pstack:poteto-mode` |
| Gemini via Antigravity | `/poteto-mode` |

Include the goal after the command. The main chat reads `skills/poteto-mode/SKILL.md` and `dispatch.md` to start or resume a record and pin the model sheet. The hooks never create tasks from prompt text. An ordinary chat with no active record gets no continuity instructions.

Each `poteto-agent` reads `worker.md`, its persona, and the shared `SKILL.md`. Only a brief that explicitly names agents the worker may start sends it to `dispatch.md`. Its own checkpoints still follow `worker.md`.

## Main chat writes

During Poteto the main chat uses the session task tool for todos. Its only project writes go under `.audit/poteto/<active-main-record-id>/`. Keep `plan.md`, `decisions.tsv`, `resume.md`, `evidence/` and `scratch/` there. Ignore `/.audit/poteto/` before use and keep it out of the index. The host stores continuity records separately. Workers handle production edits, reviewer copies, builds that write elsewhere and deliverables outside the audit directory. Use controlled Git operations and retain the existing approval and verification gates.

This installer changes workflow instructions. It does not enable filesystem containment. The separate [sandbox](../sandbox/README.md#project-checkpoints) is opt-in. Every enrolled session uses `checkpoint` to save progress in the original project's ignored `.audit/poteto/<record-id>/checkpoint.json`. Even workers in separate worktrees use the original project, each with a distinct record ID. The private registry retains recovery and ownership state. Enrolled sessions cannot use the ordinary CLI lifecycle or publish from the main chat.

## What carries over

Checkpoints belong to a single T3 thread on this machine. The hooks use the T3 thread ID or a matching active provider session in T3's read-only local database. Another thread in the same directory cannot resume the task by opening the folder. A portable handoff to another machine does not transfer the local record.

The agent saves its goal, progress, next action and checks. It records each child task ID, role and checkout immediately after dispatch and checks for outstanding work on recovery. Workers explicitly register their assigned checkout. Hooks record the Git branch and HEAD when context usage crosses the threshold. They do not copy transcripts, stash edits or make commits. The worker's checkout must remain available.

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

Every tool call in a Poteto thread passes one check in the pre-tool hook. It combines the T3 identity, the current assignment and the checkout lease.

```text
tool call -> T3 thread
   |
   |-- no record, not a Poteto child ------> pass, unrelated chat
   |-- unregistered Poteto child ---------> allow inspection, replies, status and worker registration
   |-- status save park handoff finish ----> pass, if it is the whole command
   |-- cancelled, handed off, orphaned ----> stop
   |-- write without the current lease ----> stop
   '-- destructive ------------------------> verify or approve
```

### Registration

An active Poteto main task dispatches local T3 workers with `delegate_task` and `isolation: "worktree"`. Each child runs `node "<plugin root>/hooks/continuity.mjs" worker` in its assigned worktree. The command reads the assignment from T3 and acquires the checkout lease. Startup, prompt and tool hooks never create worker records. Until registration the child can inspect files, reply, check status and run the registration command. Parent `status` lists the registered worker ID, T3 assignment, role, checkout and generation.

The CLI and pre-tool hook check T3's local assignment, child thread, provider, run and parent record. Both verify the linked Git worktree against the parent repository. The generated role label grants no special permissions. Shared checkouts, stale assignments and mismatched leases are denied. A later user turn in a completed child chat returns it to ordinary use. Provider-native agents and remote hosts are outside this registration path.

### Windows sandbox registration

The [Windows sandbox implementation](../sandbox/README.md) uses a separate host-only registration API before provider launch. The default desktop hook provides registration and checkout ownership. MXC process containment requires the sandbox backend.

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

You can save progress at milestones even when native usage is unavailable. A save leaves the context notice state unchanged. Write the progress and next action in any language. The CLI rejects blanks and placeholders such as `none`, `tbd` and `wip`. Update the progress, next action, checks or workers before saving again. The command must stand alone. Write plain quoted text without `$`, backticks or curly double quotes. The hook accepts a copy of the CLI only if its code matches the installed hooks.

## Protected operations

The pre-tool hook runs for a recognized thread with an active Poteto record. It checks common destructive commands, named deployment and messaging tools, patch deletions, worktree removal, forced pushes and merges. A blocked request shows a code. Review the full command, repository and target. To authorize one retry, reply in the parent thread with exactly `approve pstack CODE` within five minutes. A changed request replaces the pending code. Approval cannot override a failed Git check.

A provider-native subagent has its host thread's write access.

This hook can inspect only the tool names and arguments the provider supplies. It cannot enforce policy inside arbitrary scripts, shell aliases, external terminals or tools the host omits. If neither the environment nor T3 identifies a thread, the hook cannot map a call to a record. Once the thread is known, missing assignment evidence blocks registered workers. The lease check runs before a tool starts. It cannot stop a command that is already running, such as the parent's own background shell. A process with access to your account can change the plugin or its state. Keep host permissions and branch protection enabled.

### Worker ownership and handoffs

Each writer registers the real checkout root under a lock. Desktop workers use a separate worktree and run `worker` without arguments. Only the legacy registration form supports lending the parent's checkout or appending `read-only` for an inspection role. An interrupted parent revokes worker recovery, saves and guarded tool use. Stop any already running processes before replacement.

A worker runs `handoff ID DONE NEXT EVIDENCE` to freeze its checkpoint. In the parent thread, run `status` to retrieve pending handoffs. Save the remaining work in the parent checkpoint, confirm the previous writer stopped, then run `ack PARENT_RECORD_ID CHILD_THREAD CHILD_RECORD_ID`. The parent can now assign the checkout to a replacement. `status` also lists unfinished workers. If one died without a handoff, the same `ack` closes its record once T3 shows that it stopped.

### Git and PR checks

- Cleanup inventories ignored files in every directory. The guard checks the linked checkout, active records, local merge ancestry and reflog before `git worktree remove "ABSOLUTE_TARGET"`. Refresh the intended base first. Check T3 for pinned chats separately.
- For a force push, use `git push --force-with-lease=refs/heads/BRANCH:LAST_OWNED_SHA origin HEAD:refs/heads/BRANCH`. The expected SHA must come from the last confirmed push or takeover.
- For a GitHub merge, a separate worker registered as `verifier` runs the checks on the clean head and records `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS` through the continuity CLI. It can also record `PASS+NOTES` or `FAIL`. A receipt records the worker's verdict. The hook cannot establish how thoroughly it tested.
- Only the parent can request a controlled host fetch of both commits and a merge pinned to `gh pr merge N --repo OWNER/REPO --squash --match-head-commit HEAD_SHA`. If the session lacks that operation, report the block. The hook checks live GitHub metadata and rejects missing evidence, drift and unpinned commands. Keep the forge's required checks enabled because the base can change after the read.
- The GitHub watcher uses Bun and authenticated GitHub CLI. Pass `--expected-base TRUNK` with `--queued-stack`. A queue can complete only when each PR reports a merge commit and timestamp on that branch. A missing CLI, unsupported forge or unavailable check is a reason to stop.

## Check or restore the installation

Run these commands from the project root. The installer verifies the known pre-installation files and refuses unknown changes. The upstream installer can replace custom hooks and its stock diagnostic can flag them as modified.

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
