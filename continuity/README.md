# Poteto continuity for T3 Code

This local customization targets the three pstack 3.1.2 installations on this Windows machine. Use Node 22.24 or later. T3 Code 0.1.16 loads the registration code through the existing provider hooks on the ordinary desktop connection. No extra pairing or login command is needed for registration.

## Start a task

| T3 provider | Command |
| --- | --- |
| Codex | `$t3-pstack:poteto-mode` |
| Claude Code | `/t3-pstack:poteto-mode` |
| Gemini via Antigravity | `/poteto-mode` |

Include the goal after the command. The main chat reads `skills/poteto-mode/SKILL.md` and `dispatch.md` to start or resume a record and pin the model sheet. The hooks never create tasks from prompt text.

In a Git project with commits, the main chat asks you to confirm the [source branch](#local-landing) before work starts. Your pick stays with this chat across goals and restarts unless you choose another branch.

The first reply includes `/t3-pstack:poteto-mode off THREAD_ID` with this chat's ID. Send that command as your entire message to turn off Poteto in the named chat, even before you pick a branch. Omit the ID for the current chat. The provider spellings above also work with `off`. The hook closes the main record and revokes its workers. Ordinary requests to stop work leave the mode on.

Each `poteto-agent` reads `worker.md`, its persona, and the shared `SKILL.md`. Only a brief that explicitly names agents the worker may start sends it to `dispatch.md`. Its own checkpoints still follow `worker.md`.

## Main chat writes

During Poteto the main chat uses the session task tool for todos. Its only project writes go under `.audit/poteto/<active-main-record-id>/`. Keep `plan.md`, `decisions.tsv`, `resume.md`, `evidence/` and `scratch/` there. Ignore `/.audit/poteto/` before use and keep it out of the index. The host stores continuity records separately. Workers handle production edits, reviewer copies, builds that write elsewhere and deliverables outside the audit directory. Use controlled Git operations and follow [Landing](landing.md) for verification.

Give script probes and edits to a worker. The main chat can run read-only inline code, scripts tracked by Git in their own checkout, the installed plugin and the shared Git directory's `pstack/` tools. The hook refuses recognized commands that run untracked scripts, including in `scratch/`, `node_modules/` or a temporary folder. This includes a script that the same command writes and then runs, even if the file does not exist yet.

For interpreters the hook checks the first file and every argument with a script extension. It can refuse an untracked script passed as data and miss an extensionless script after a tracked option value.

The hook checks literal commands, common wrappers, redirects and file writes. It can miss computed paths, commands built at runtime, unfamiliar wrappers and writes inside a tracked script or child process. It checks Git tracking only. A tracked file may have local edits.

The separate [sandbox](../sandbox/README.md#project-checkpoints) is opt-in. Every enrolled session uses `checkpoint` to save progress in the original project's ignored `.audit/poteto/<record-id>/checkpoint.json`. Even workers in separate worktrees use the original project, each with a distinct record ID. The private registry retains recovery and ownership state. Enrolled sessions cannot use the ordinary CLI lifecycle or publish from the main chat.

## What carries over

Checkpoints belong to a single T3 thread on this machine. The hooks use the T3 thread ID or a matching active provider session in T3's read-only local database. Another thread in the same directory cannot resume the task by opening the folder. A portable handoff to another machine does not transfer the local record.

The agent saves its goal, progress, next action and checks. It records each child task ID, role and checkout immediately after dispatch and checks for outstanding work on recovery. Registration creates a home for each worker. Hooks record the Git branch and HEAD when context usage crosses the threshold. They do not copy transcripts, stash edits or make commits. Keep the home available for recovery.

At 75% of the autocompaction window, the hook asks the main chat to save a checkpoint or the worker to hand off. Each task gets one notice until a native reading falls below 75%. Missing or invalid usage leaves the last state unchanged and never blocks a tool. T3 estimates, tool counts and compaction do not trigger notices.

| Provider | Source and limits |
| --- | --- |
| Codex | After a tool call, the rollout's latest `token_count` gives the reported window and last request total. The default autocompaction limit is 18/19 of that window. A lower root-level `model_auto_compact_token_limit` in `config.toml` takes precedence. A newer matching `token_usage_record` supplies the total if it arrives first. |
| Claude Code | After a tool call, the hook adds the latest assistant input, cache creation and cache read tokens. The hook caps the [autocompaction window](https://code.claude.com/docs/en/model-config#set-the-auto-compact-window) at the model size from the hook event. It checks the environment, project settings, user settings, then the model default. With autocompaction off, it uses the full model window. |
| Antigravity | Before an invocation, the hook reads the latest `gen_metadata` row in the conversation's SQLite database. Field 4 of `context_window_metadata` gives the autocompaction window in `agy` 1.6.1. |

The hook cannot see Claude’s `--autocompact` or Codex’s `-c` launch arguments, or managed Claude settings.

Codex and Claude Code search only the last 1 MiB of the session transcript. A compaction boundary can leave usage unknown until the next report. Enrolled sandbox sessions use manual checkpoints at milestones.

A worker returns a HANDOFF report with the remaining work. The parent verifies the checkout and dispatches a fresh worker with that report after the old writer stops. This requires the agents to follow the installed instructions. A hook cannot start a T3 worker itself. A sudden crash can lose progress since the last save.

The agent parks an unfinished task before yielding. Recovery hooks prompt it to read the checkpoint, check the latest user request and resume with the saved model sheet. Poteto mode stays on in the main chat until you send the off command. The main record never expires. `Stop` leaves it active even with no workers. A Codex interrupt or chat clear revokes existing workers and keeps the main checkpoint. For a new request, the main chat follows the same rules. After it resolves unfinished workers and handoffs, `begin "new goal"` replaces the old goal without disabling the guard.

Workers still use `finish ID`. `Stop` closes an unparked worker when T3 confirms it has no pending children. Interrupting a worker closes its record. Worker records expire after seven days without an update. Pending handoffs remain available until acknowledgement.

## The gate

Every tool call in a Poteto thread passes one check in the pre-tool hook. It checks the T3 identity, assignment and worker role.

```text
tool call -> T3 thread
   |
   |-- user-only override or release -------> stop
   |-- ordinary chat -----------------------> check pick for implementers
   |-- delegated local T3 child ------------> verify assignment and require registration
   |-- continuity command -----------------> check identity and arguments
   |-- cancelled, handed off, orphaned ----> stop
   |-- main runs an untracked script ------> delegate
   |-- main needs a source pick -----------> ask before writes, delegation or Landing
   |-- orchestrator writes production -----> delegate
   |-- worker edits outside its home ------> stop
   |-- deletes or reconfigures the remote -> stop
   '-- force push or worktree removal ----> check Git constraints
```

### Registration

Omit `isolation` on local `delegate_task` calls. Registration creates the same home either way. Any checkout created by T3 goes unused. Supply an explicit role and a unique `clientRequestId`. This also applies to ordinary chats after setup. Start the brief with `node "<absolute plugin root>/hooks/continuity.mjs" worker`. Run it alone with the worker's provider plugin. The command returns the same ID and home on retry.

Use the [project layout and setup commands](main.md#project-layout). Registration uses the T3 project root. It names homes after thread IDs and returns the absolute path in `active.cwd`.

- Implementers get `worktrees/<name>` on `t3/<name>` tracking the source branch the user picked for the main chat.
- Other roles get `.audit/<role>/<name>`. Review maps to auditor and test to tester. Use native reads and commands. Make edits in your home. For verification, add a detached worktree there with `git -C PROJECT worktree add --detach HOME REVISION`.

The hook matches the parent request to the assignment, provider and run. It rejects stale or conflicting assignments. A Poteto parent can list workers with `status`. Registration leaves ordinary parents outside Poteto mode.

If Node is off PATH, use the exact executable and CLI paths from the hook's registration message. Keep the same command prefix for each subsequent call.

```powershell
& "<absolute path to node.exe>" "<absolute plugin root>/hooks/continuity.mjs" worker
```

```bash
"<absolute path to node.exe>" "<absolute plugin root>/hooks/continuity.mjs" worker
```

### Optional desktop verifier reads

Without a native file reader, run each command alone after registration. The first three print the installed worker instructions, persona and skill.

```text
node "<absolute plugin root>/hooks/continuity.mjs" guide worker
node "<absolute plugin root>/hooks/continuity.mjs" guide agent
node "<absolute plugin root>/hooks/continuity.mjs" guide skill
node "<absolute plugin root>/hooks/continuity.mjs" read "src/file.mjs"
```

`read` prints a single regular file from the assigned checkout. Use a relative path. Links, junctions, Git metadata, device names, alternate data streams and shell commands are blocked.

### Desktop checks

For these optional MXC checks, add a detached worktree at the root of your home first. Use the same executable and plugin path as registration.

```text
node "<absolute plugin root>/hooks/continuity.mjs" verify git diff SOURCE HEAD
node "<absolute plugin root>/hooks/continuity.mjs" verify git show HEAD
node "<absolute plugin root>/hooks/continuity.mjs" verify node --test
```

Supported Git commands are `diff`, `show`, `status`, `log`, `rev-parse` and `ls-files`. Use simple literal arguments. Node accepts optional relative test filenames. MXC mounts the checkout and Git data read-only, blocks networking and discards the private scratch directory after each command. Checkouts with links or unsupported files fail closed. Pairing is unnecessary.

### Desktop verification artifacts

A registered T3 review or test worker can add one new text file per command.

```text
node "<absolute plugin root>/hooks/continuity.mjs" artifact report.txt "Checks passed"
```

Run the command alone. Use a simple filename like `report.txt` and up to 4096 UTF-8 bytes of single-line text. Avoid quotes, shell operators and variable expansion. The CLI rechecks the live assignment and invokes the installed Windows Worker Sandbox release. MXC creates the file under the original project and returns its path. If the runtime is unavailable, report the failure. There is no direct write fallback. Enrolled sessions use the `artifact({name,text})` tool.

### Windows sandbox registration

The [Windows sandbox implementation](../sandbox/README.md) uses a separate host-only registration API before provider launch. The desktop hook checks write destinations. MXC process containment requires the sandbox backend.

`store(root, childThread).registerSandbox(assignment)` expects an authenticated dispatcher to verify the linked worktree and supply its canonical path. The method trusts its caller. It has no CLI command.

| Field | Meaning |
| --- | --- |
| `parentThread`, `parentId` | Thread and record ID of the active parent task |
| `assignmentId` | T3 task ID |
| `role`, `goal` | One of `implementation`, `tester`, or `auditor`, plus the assigned work |
| `cwd`, `generation` | Separate checkout and next lease generation, starting at 1 |
| `policyVersion` | Identifier of the policy the host must enforce |

The parent sees each reservation in `workers(parentId)`. An identical retry returns the existing pending record while its lease remains valid. A lease with a matching registration in progress can restore a missing record after a crash. Changed assignments and stale generations fail.

**Pending workers cannot use tools.** The provider hooks leave the reservation in place on stop or interrupt. The host probes MXC before activation, binds each provider session and calls `sandboxCall` for ownership and checkpoint checks. Run `node --test continuity/sandbox.test.mjs` from the project root to check registration and hook denials with temporary Git worktrees.

Only sandbox sessions reserve checkouts. A replacement needs a fresh assignment and the next lease generation. T3 must confirm that the previous worker and its descendants stopped.

### Manual checkpoints

You can save progress at milestones even when native usage is unavailable. A save leaves the context notice state unchanged. Write the progress and next action in any language. The CLI rejects blanks and placeholders such as `none`, `tbd` and `wip`. Update the progress, next action, checks or workers before saving again. The command must stand alone. Write plain quoted text without `$`, backticks or curly double quotes. The hook accepts a copy of the CLI only if its code matches the installed hooks.

## Protected operations

The pre-tool hook checks forced pushes and worktree removal. Follow the manual instructions for irreversible actions. The sandbox enforces its own command restrictions.

The hook also refuses these remote changes from the main chat and its workers. No approval overrides it. Make the change yourself on GitHub or in your own terminal.

- Deleting a repository or a release with `gh`.
- Deleting a remote branch with `gh pr merge --delete-branch`, `gh pr close --delete-branch` or `gh api`. The hook also refuses `git push` deletions and pruning, which can remove branches or tags. Dry runs are allowed.
- Changing repository settings with `gh`. This covers `gh repo edit`, `rename`, `archive`, `unarchive` and `deploy-key`. It also covers branch renames and writes through `gh api` to the repository, rulesets, branch protection, transfers, collaborators, deploy keys and Actions permissions. Secrets and variables are not covered.
- Using `gh api graphql` to delete a branch with `deleteRef`, update, delete, archive or unarchive a repository, or create, update or delete a repository ruleset or branch protection rule.

Desktop workers cannot start provider-native subagents.

This hook can inspect only the tool names and arguments the provider supplies. It cannot enforce policy inside arbitrary scripts, shell aliases, external terminals or tools the host omits. If neither the environment nor T3 identifies a thread, the hook cannot map a call to a record. Once the thread is known, missing assignment evidence blocks registered workers. It cannot stop a command that is already running, such as the parent's own background shell. A process with access to your account can change the plugin or its state. Keep host permissions and branch protection enabled.

### Worker assignments and handoffs

Desktop workers can read anywhere and edit only within their homes. T3 supplies the role for desktop registration. An interrupted parent revokes worker recovery, saves and guarded tool use. Stop any already running processes before replacement.

A worker runs `handoff ID DONE NEXT EVIDENCE` to freeze its checkpoint. In the parent thread, run `status` to retrieve pending handoffs. Save the remaining work in the parent checkpoint, confirm the previous writer stopped, then run `ack PARENT_RECORD_ID CHILD_THREAD CHILD_RECORD_ID`. Pass the saved progress to the replacement. `status` also lists unfinished workers. If one died without a handoff, the same `ack` closes its record once T3 shows that it stopped.

### Local landing

After `begin`, run `source` to check this chat's pick. If a pick is missing or the user names a different branch, infer the branch from their messages and ask with the question tool. Wait for confirmation, then run `source BRANCH` before any delegation, file write or Landing command.

Ask even if the user named the branch. Offer exact branch names with the recommendation first. On Antigravity, end the turn with the question and wait for the user's reply. The model interprets typed answers. For a new branch, name START in the question and add `--from START`. Keep the pick across goals unless the user names another branch. Workers cannot pick. Outside Poteto, only implementation delegations need a pick. Non-Git projects and empty repositories need none.

The pick and backup use the same branch name on the upstream remote or origin unless Git selects a different push destination, for example with `push.default=upstream`. If the remote is ahead, the pick fast-forwards. If both sides have new commits, have a worker merge the remote through Landing. Report warnings about missing branches or unreachable remotes. A previously fetched branch remains available offline.

Each protected branch has a locked checkout under `branches/<name>/` in a bare project. Run `landing layout` to move an existing checkout or an old `main/` there. Rerun it after a crash. It preserves staged, untracked and ignored files and stops if a Git setting makes the move unsafe. Existing single-branch gates keep their history.

The gate and records live under `<shared git dir>/pstack/`. Registration refreshes the shipped tool and hooks without changing review records or consulting origin again. Existing hooks continue to run. For custom hooks, `config.json` remembers the previous path and the managed hooks forward arguments and stdin from each worktree. If another tool resets `core.hooksPath`, the next registration or landing command restores it. If a source branch moved meanwhile, landing stops until the user accepts that move with `override`. With a custom hooks folder, moving the project turns off both the gate and the project's hooks until then, because Git only accepts an absolute path there.

Git starts a shell for every ref change once a `reference-transaction` hook exists. On Windows that adds a fraction of a second to a commit or checkout, and about a minute to a fetch that brings in a thousand new branches. Provider guards reject direct writes to those folders and commands overriding the hooks path.

Follow [Landing](landing.md). The worker commits with a `Contract:` line, runs `check`, reconciles with the source branch and files `ready` with test commands and answers. An independent reviewer runs `show` and files `verdict` in a detached checkout. The verdict is PASS or FAIL. Findings mean FAIL, and both can carry notes. The gate requires a pass for the exact tree against the current source tip. History comes from Git's log of each branch, which registration turns on with `core.logAllRefUpdates` and keeps as long as the branch with `gc.refs/heads/*.reflogExpire`. Someone who empties these logs by hand can lose links between old and new work. The hook saves the log of a branch before Git deletes it. History follows a branch through rebases, squashes, renames and resets to the source branch. It does not follow commits picked onto a new branch. The main chat records decisions with `decide` and runs `land` one branch at a time. Report failed backups. The local source remains authoritative.

The audit and clean check accept work merged into any protected source branch. Keep every source folder. The clean check skips ignored files and checks the linked checkout, tracked changes, untracked files, merge ancestry and reflog. Check T3 for pinned chats separately before removing a worktree. The overlay removes the pull request playbooks, skills and watcher. When the user asks for a pull request, use T3's own pull request tools.

## Check or restore the installation

Run these commands from the project root. The installer verifies the known pre-installation files and refuses unknown changes. The upstream installer can replace custom hooks and its stock diagnostic can flag them as modified.

```powershell
node --test continuity/*.test.mjs
node continuity/install.mjs check
```

To restore the previous manual-only plugins, run `node continuity/install.mjs restore`. To reapply this version to the known originals, run `node continuity/install.mjs install`. Neither command changes the model sheet. The backup path is in `~/.config/t3-pstack/continuity-install.json`.

## Check status or end Poteto mode

Checkpoints live under `~/.local/state/t3-pstack/continuity`. Keep secrets out of them. In the relevant T3 thread's shell, use the Codex copy of the shared CLI.

```powershell
node "C:/Users/Administrator/.codex/plugins/cache/t3-pstack/t3-pstack/3.1.2/hooks/continuity.mjs" status
```

`begin` and `status` show the exact command in `offCommand`. The hook checks the newest user message in the sending chat against T3's database. You must have sent the command after the target mode started. Quoted commands and agent messages do not count. If the hook missed the command, `finish ID` in the target chat checks that chat's latest message again. `begin` refuses to start a task while the latest user message is an off command. If T3 is unavailable, the mode stays on and `begin` waits for a readable database.

If the shell lacks a thread ID, put `--thread <T3-thread-id>` before the command. A record ID and a T3 thread ID are different.
