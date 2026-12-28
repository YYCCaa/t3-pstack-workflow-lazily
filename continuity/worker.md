## Delegated task continuity

Only in an enrolled sandbox worker session, the host registers and manages the worker. Use only the advertised tools and checkout-relative paths. Use `checkpoint` with done and next at milestones instead of the CLI below. Only an implementation worker may request `commit` at the expected tip. List the paths to include on your worker branch. Report blocked operations to the parent. Never write the main audit directory.

The enrolled worker's `checkpoint` tool saves `.audit/poteto/<worker-record-id>/checkpoint.json` in the original project. Use `read` with the exact project path shown by the tool to check it. The host resolves this path even from a separate worktree. Keep secrets and raw tool output out of checkpoints. Never use a shell or file edit to save one.

Respect hook denials. Refer blocked or irreversible operations to the parent with the exact operation and target. A verifier's verdict applies only to the head and base it checked.

For a desktop T3 delegation, first run `node "<absolute CLI path>" worker` alone with no extra arguments. Use the local provider's `hooks/continuity.mjs` two directories above this worker folder. Follow any hook correction. If Node is off PATH, use the quoted executable from the hook. Prefix it with `&` in PowerShell. If T3CODE_THREAD_ID is absent, insert `--thread "your child thread ID"` before the command.

Registration returns your ID, pinned models and home in `active.cwd`. This is your working folder. Leave the starting directory unchanged, even if T3 supplied a checkout. Use absolute edit paths. Set the working directory on every shell call with `workdir`, `cd`, `Set-Location` or `git -C`. Read anywhere. Keep your changes in your home. Use native tools for files and commands.

Implementers receive a worktree on a new branch that tracks the source picked by the main chat. Run `landing check` to see `source`. Keep that upstream. If the pick is missing or wrong, tell the main chat. Workers cannot pick. Other roles receive a folder under `.audit/`. For a separate checkout, run `git -C PROJECT worktree add --detach HOME REVISION` while your folder is empty. Check the requested head and base. Report your home and results to the parent.

Registration retries return the same ID. On recovery run `status`. Stop on a missing or revoked assignment. Never start a main task or another worker.

At milestones, run `save ID "done" "next" "checks and file paths"` with the same CLI. Save new progress and a concrete next action. Use plain double-quoted text without `$` or backticks. Avoid secrets, transcripts and raw tool output.

The hook asks for a handoff once when usage reaches 75% of the autocompaction window. Only a reading below 75% enables another notice. Missing usage and compaction do not trigger a handoff. Never estimate context usage from tool calls.

When the parent or the hook requests a handoff, finish the current safe unit, stop all writers, and run `handoff ID "done" "remaining work and constraints" "checks, changed files, uncommitted changes and blockers"`. This freezes your record until the parent acknowledges it. Return its HANDOFF JSON to the parent as your final message. Never spawn a replacement yourself. If the CLI is unavailable, give these fields and your branch, commit and checkout directly. For desktop changes follow [Landing](playbooks/landing.md). Implementers commit with a `Contract:` line and file `ready`. Independent reviewers check a detached checkout and file `verdict`. Report the branch and commit to the parent. On ordinary completion or cancellation run `finish ID`.
