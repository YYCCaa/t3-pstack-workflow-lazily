# Windows file isolation for T3 workers

**Opt-in implementation for T3 Code 0.1.16 and t3-pstack.** See the [Windows deployment and verification notes](sandbox/README.md) for the active backend, provider coverage and remaining limitations.

T3 automatically registers each child agent with Poteto and assigns it a linked Git worktree before the child starts. T3 uses Microsoft Execution Containers (MXC) to confine the child's writes to that checkout and private runtime files. **Only a short-lived Git process** can update selected shared metadata. T3 starts that process when a worker requests a commit.

This lets a tester launch Godot and save frames. An auditor can inspect history and hash a build. Neither needs write access to the parent checkout. An implementation worker can produce commits without giving every command, dependency, and test access to the shared Git object store.

## Why split the permissions?

The existing Poteto guard checks the working directory of a shell command. A program can open a different path after it starts. The guard also rejects commands it does not recognize as inspections. Two testers registered as read-only could not launch a script that writes frames. An auditor could not run the requested Git history and package hash checks.

A [linked worktree](https://git-scm.com/docs/git-worktree) has its own files and index, but it shares objects and most refs with the parent repository. A branch name alone cannot protect those resources.

| Design | What it permits | Decision |
|---|---|---|
| Grant the worker selected Git directories for its lifetime | Ordinary shell access to the shared object store, including deletion and replacement of existing objects | Reject. The same permissions reach build scripts and child processes. |
| Grant selected Git directories to a separate commit process | T3 controls the executable, arguments, input paths, and destination ref | Adopt. The worker requests a commit through T3. |
| Give each worker an independent clone | No shared Git writes when the clone has its own objects and no hard links | Alternative for repositories that cannot meet the restrictions below. Requires a separate import and review path. |

The threat model includes accidental edits and untrusted commands inside a worker. It trusts the host OS, T3, the installed Git binary, and the commit service. A compromised commit service can damage shared objects. Workers with object access can read repository history, including other branches. Use independent repositories with a restricted history when either risk is unacceptable.

## Who owns each operation?

| Component | Responsibility |
|---|---|
| T3 dispatcher | Allocate the worktree, register the assignment, bind it to a provider session, and revoke it. |
| T3 execution service | Start [MXC ProcessContainer](https://learn.microsoft.com/en-us/windows/apps/develop/mxc/) workloads through `@microsoft/mxc-sdk`. Enforce the same policy for every provider. |
| Poteto hooks | Enforce task ownership, checkpoints, handoffs, and approval rules. Record decisions and report denials. |
| T3 commit service | Validate a commit request, run fixed Git operations, and return the resulting commit ID. |
| Parent | Inspect the diff and evidence at that commit. Own integration, remote operations, maintenance, and cleanup. |

The dispatcher stores one assignment outside the worker's writable paths. It records the task and worker IDs, generation, role, base commit, expected tip, full branch ref, checkout, Git directories, scratch directory, and policy version. A generation identifies one period of exclusive ownership. A replacement worker gets a new generation.

T3 derives the assignment from its own dispatch record. The worker supplies no trusted path, branch, role, or sandbox settings. The provider receives a session bound to that assignment. T3 rejects requests from a different session or an expired generation.

## Automatic registration for child agents

For a Poteto-managed task, T3 registers every delegated child, including testers, auditors, and replacement workers. The parent describes the job and selects a role. Neither agent needs to copy a `CONTINUITY` line into the brief or run `continuity.mjs worker`. Only the parent starts the main task. This change leaves the global session hook off.

### Installed desktop behavior

On the default desktop connection, the [provider hooks](continuity/README.md#registration) verify the live T3 assignment and register a local Poteto worker during provider startup or at the pre-tool check. The parent requests a worktree on dispatch. Shared checkouts are rejected. The default desktop path starts the provider before registration and relies on the installed hooks for tool admission. The earlier host reservation, MXC probe and controlled commit service below apply to the separate Windows Worker Sandbox backend.

### Dispatch sequence

1. **Reserve the assignment.** On `delegate_task`, T3 authenticates the parent session and checks its active Poteto record and delegation rights. It reserves a task ID and child thread ID without starting the provider. The parent record ID and `clientRequestId` identify one dispatch.
2. **Prepare the checkout.** T3 [prepares the worktree](#worktree-preparation) and claims exclusive ownership for this assignment and generation. It derives the role and allowed operations from the authorized dispatch.
3. **Register with Poteto.** T3 sends the parent thread and record IDs, task ID, child thread ID, role, goal, verified checkout, generation, and policy version through a host-only interface. Poteto verifies the live parent and assignment, inherits the parent's pinned models, creates the worker record, and returns its ID.
4. **Verify containment.** T3 persists the worker record ID alongside the assignment and updates the parent's worker list. The execution service starts MXC and probes allowed and forbidden paths before giving the provider any tools.
5. **Admit the child.** T3 rechecks the parent and generation, binds the provider session, and marks the assignment active. The first child call can read the task instructions or start authorized work. On each call, the guard checks the live binding against the host record. A missing binding blocks execution.

If a child has explicit permission to delegate, T3 repeats this sequence with that child as the immediate parent. The new agent gets its own checkout and registration. A subprocess such as Godot stays in the launching agent's sandbox.

### Retries, cancellation, and recovery

| Event | Required behavior |
|---|---|
| Duplicate dispatch | Return the existing assignment and its current status. Reject reuse of the same key with a changed role, goal, or checkout request. |
| Crash after Poteto registers the child | Look up the worker record by task ID and generation. Resume the incomplete steps only after verifying the same parent, child, and checkout. |
| Registration or sandbox probe fails | Keep tools disabled, stop any sandbox processes, revoke any partial registration, and report the failed step to the parent. Preserve the checkout until ownership is reconciled. |
| Parent cancels or loses authority | Block new calls throughout the descendant tree. Stop active processes and reconcile pending commits before releasing any checkout. |
| Replacement after handoff | After the old generation stops, use a fresh dispatch ID and generation. Register a new child against the preserved checkout and branch. Reject calls from the old session. |

### Worktree preparation

1. For a new assignment, T3 resolves the base commit and creates a linked worktree on `refs/heads/workers/<id>/run`. The ID is a host-generated path component that stays fixed across handoffs. T3 reserves this namespace and disables automatic branch renaming for the assignment.
2. T3 resolves the checkout and Git directories with `git rev-parse --show-toplevel`, `--absolute-git-dir`, and `--path-format=absolute --git-common-dir`. It verifies the paths against its own worktree inventory. The Git worktree name can differ from the worker ID.
3. T3 verifies the local filesystem supports the policy. It checks the Git ref format, creates the branch and reflog directories, and prepares private scratch space. The first release supports local NTFS repositories with the Git `files` ref backend.

### Tool execution

Shell commands, child processes, patches, editor writes, and generated files must all pass through the sandbox. A provider that writes files on the host needs a sandboxed adapter before enrollment. [MCP servers have separate permissions](https://learn.chatgpt.com/docs/permissions). T3 exposes only approved operations, including a read-only transcript reader scoped to the assignment. Block direct network access, including host loopback services that can write files. Route approved dependency downloads through a separate service. Keep model credentials in the host adapter.

## Filesystem policy

Let `W` be the checkout, `P` its private Git directory, `G` the common Git directory, and `<id>` the host-assigned worker ID. T3 resolves absolute paths before generating the [MXC policy](https://github.com/microsoft/mxc/blob/main/docs/schema.md). Each process starts with no grants. The table describes the required effective access.

| Resource | Worker process | Commit process |
|---|---|---|
| Source and generated files in `W` | Read and write | Read |
| `W/.git` pointer and host-managed policy files | Read | Read |
| Private temporary files, build caches, and runtime profile | Read and write within this worker's scratch directory | Separate private scratch directory |
| `P`, including the index and private `HEAD` | Read | Read and write |
| `G/objects` | Read | Read and write |
| `G/refs/heads/workers/<id>/` and `G/logs/refs/heads/workers/<id>/` | Read | Read and write |
| Other Git refs, config, hooks, and packed refs | Read as required | Read as required |
| Approved evidence and tool installations | Read | Only required tools |
| Parent and sibling working files, other users' profiles, credentials, and unrelated host files | No access | No access |

Grant only the necessary Windows runtime reads. Redirect `TEMP`, `TMP`, `DOTNET_CLI_HOME`, NuGet caches, Godot user data, and logs to private paths. Verify the actual destinations, including programs that use Windows known folders. Keep credentials and the T3 control store outside those paths. If an auditor needs a parent artifact, expose a read-only snapshot with its source commit and digest.

Protect the checkout's Git pointer against replacement, deletion, and rename. Reject overlapping roots and untrusted path redirections. Verify the final target of host-side file operations through open handles. Reject unsupported junctions, symbolic links, hard links, and alternate data streams at the commit boundary. If a backend cannot enforce a required restriction, refuse the assignment.

Write access to a directory covers more than one file. Git needs adjacent lock files, so MXC grants the commit process the worker's ref directory. The commit service accepts only the exact registered ref. Neither sandbox receives write access to all of `G`. Defer repository maintenance, ref packing, and worktree pruning until the affected assignments have stopped.

## How a worker commits

Only implementation assignments receive the commit operation. Testers and auditors have private writable checkouts for experiments. T3 collects their evidence separately and never imports those edits.

The commit request contains a request ID, expected tip, explicit repository-relative file paths, and message. The authenticated session identifies the assignment. The response contains the old tip, new tip, tree ID, and changed paths. No request field contains executable code or Git options.

1. **Freeze the input.** Lock the assignment, stop its writers, and drain outstanding edits. Verify the generation, checkout identity, symbolic `HEAD`, and exact tip. Reject an unexpected staged index, a merge in progress, or a changed worktree mapping. Hold the lock through publication.
2. **Prepare the process.** Launch a trusted Git executable with a clean environment, network disabled, and the commit policy. Pin the Git directory and worktree. Scope [`safe.directory`](https://git-scm.com/docs/git-config) to this checkout for this invocation. Disable automatic maintenance. Use a host-controlled empty hooks directory. Exclude filters, signing programs, and external helpers from this process. Decline unsupported configurations.
3. **Stage the files.** Set `GIT_INDEX_FILE` to a fresh private index. Run [`git read-tree`](https://git-scm.com/docs/git-read-tree) on the expected tip. Stage only validated literal paths, including explicit deletions. Compare the staged diff with the request and the assignment's allowed files. Reject unexpected paths, submodules, and empty changes. Run `git write-tree` to obtain the tree ID.
4. **Apply repository checks.** Run required validation against the proposed tree in a separate restricted process. Record the result against its tree ID. [`git commit-tree`](https://git-scm.com/docs/git-commit-tree) does not provide the normal [commit hook workflow](https://git-scm.com/docs/githooks). If a required check or signature cannot be honored, stop before advancing the branch.
5. **Publish once.** Use `git commit-tree <tree> -p <expected>` with the message on standard input. Persist the request ID, input digest, old tip, and proposed commit. Recheck the generation. Run [`git update-ref --no-deref <ref> <new> <expected>`](https://git-scm.com/docs/git-update-ref) on the registered branch. Git rejects a stale tip.
6. **Reconcile the index.** Verify the new tip and parent. Unset `GIT_INDEX_FILE` and refresh the managed index with `git read-tree <new>` without `-u`. Leave the working files intact. Verify the committed diff and report any remaining edits before reopening the worker session.

On a retry, match the request ID and input digest. If the ref equals the recorded new commit, finish reconciliation and return the existing result. If it still equals the old tip, revalidate the assignment and proposed tree before retrying publication. Any other tip requires reconciliation by the parent. Never force a ref backward or delete an unexplained lock.

## Live testing, audit, and handoff

The [Godot launcher](C:/AiFactoryGame/tools/play.ps1) starts the game and returns after the first frame. Later calls deliver input through files in `.audit/<session>`. [Codex's MXC launcher](https://learn.chatgpt.com/docs/windows/windows-sandbox) stops children when the foreground command exits. T3 therefore needs a foreground session process that stays alive through launch, input, frame capture, and quit. Test GPU access before enabling this workflow. The [foreground game driver](sandbox/game-driver.cjs) exercises the game's file protocol directly.

An auditor receives read-only evidence and a scoped transcript reader. Allow Git history, file hashing, and read-only status with `GIT_OPTIONAL_LOCKS=0`. Poteto should distinguish denied filesystem access, unavailable tools, stale ownership, and a due checkpoint. Log the operation, assignment, policy version, and reason without logging secrets.

When a worker stops, T3 revokes its session, drains the process tree, and reconciles any pending commit before releasing the checkout. Preserve uncommitted changes and evidence on handoff. A successor reuses the checkout only after the previous generation has stopped. The parent reviews the exact commit before integration. A changed tip invalidates that review.

## Evidence and rollout

The original experiment used Windows 11 Home 26H2, Git for Windows 2.49.0, and Codex CLI 0.178.0 with explicit MXC selection. It used a temporary repository with two linked worktrees. The experiment allowed broad reads to isolate write behavior. Later [integration tests](sandbox/README.md#what-the-fixtures-verify) cover restricted reads, enrollment and cancellation. The live subscription checks and the scripted delegation tests measure separate parts of the system.

| Experiment | Observed result |
|---|---|
| Ordinary `git commit` with selective metadata grants | The ref advanced and Git returned success, but stderr reported a denied `packed-refs.lock`. Broadening access to the common directory would expose unrelated refs and hooks. |
| Separate edit and commit processes | Both editors created local files. Attempts to write the parent, sibling, object store, private Git directory, and assigned ref directory failed. The commit processes could not write source files. |
| Concurrent commits using private indexes | Both branches advanced from the same base. The parent tip stayed fixed, both checkouts were clean, and `git fsck --full` passed. |
| Stale tip and branch scope | Git rejected stale updates and branch creation outside the assigned namespace. A second branch inside the namespace succeeded, which is why T3 must enforce the exact ref. |

Roll out behind an opt-in T3 setting. Keep the current guard active until the provider passes the checks below. Change the shell inspection rule only for sessions with verified containment. Preserve checkpoint, approval, and ownership rules.

| Release gate | Required evidence |
|---|---|
| Automatic registration | Dispatch an implementer, tester, and auditor without registration instructions. Verify each has one worker record and an exclusive checkout before its first tool call. Confirm the parent can see all three. |
| Startup recovery | Replay a duplicate dispatch and interrupt startup after Poteto registration. Confirm one child session starts. Fail a sandbox probe and cancel a pending dispatch. Confirm neither child executes a tool. |
| Provider coverage | Repeat allowed and denied writes through the shell, nested processes, native file edits, patches, and each enabled tool server. Confirm that protected files retain their original contents. |
| Boundary enforcement | Exercise shared Temp, Git pointer replacement, aliases, links, renames, and concurrent path changes. Verify that unrelated credentials and other workers' private data cannot be read. |
| Git recovery | Repeat the concurrent fixture. Interrupt before and after ref publication, retry the same request, and verify one commit, a reconciled index, and preserved unstaged files. |
| Game workflow | Run restore, build, tests, and a GPU session with multiple inputs, save, reload, and quit. Confirm that no process or writable cache leaks across assignments. |
| Audit and handoff | Read the scoped transcript, verify a package digest, recover a dirty checkout, and reject a request from the previous generation. |

If a gate fails, stop admitting affected assignments. Preserve worktrees and evidence for recovery. Disabling the feature must never restart a protected assignment with unrestricted access.
