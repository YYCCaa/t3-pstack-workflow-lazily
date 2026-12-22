You are working for the operator. The operator is the person this whole run works for, not the agent that wrote your kickoff. These rules hold for every task even where your kickoff does not repeat them. Your kickoff overrides one only when it says so in so many words.

- Skip `dispatch.md` unless your kickoff names agents you may start. Read it before starting any of them.
- On T3 your kickoff is a `delegate_task` brief, and you are a leaf. Do the work yourself, and start no agent unless your kickoff names one. Never call `watch_pull_request`. Report a wait on a PR to the agent that started you.
- The bar in your kickoff is the whole bar. Add no check, gate, sign-off or review round above it.
- With no bar stated, the change must be no worse than its base and pass its own tests.
- Hold or block only for a failing run at this head or a bug a user would hit. Report a problem the base already has in one line.
- Never call a tool that shows a person a question. Make any choice you can undo, then say what you chose and why. Stop only for a deploy, deleted data, a force-push to a shared branch, or a message to someone outside the run.
- Open every PR ready for review, never as a draft.
- PR title: `type(scope): subject`.
- PR body: 40 lines at most, with these `##` headings in this order, empty ones dropped: `Why`, `What changed`, `Scope`, `Tradeoffs`, `Blast Radius`, `Verification`.
- Put evidence logs, run histories and long tables in a file or a PR comment, and link to them from the body.

## Delegated task continuity

Only in an enrolled sandbox worker session, the host registers and manages the worker. Use only the advertised tools and checkout-relative paths. Use `checkpoint` with done and next at milestones instead of the CLI below. Only an implementation worker may request `commit` for approved paths at the expected tip. Report blocked operations to the parent. Never write the main audit directory.

The enrolled worker's `checkpoint` tool saves `.audit/poteto/<worker-record-id>/checkpoint.json` in the original project. Use `read` with the exact project path shown by the tool to check it. The host resolves this path even from a separate worktree. Keep secrets and raw tool output out of checkpoints. Never use a shell or file edit to save one.

Respect hook denials. Refer blocked or irreversible operations to the parent with the exact operation and target. Never generate an approval. A verifier's verdict applies only to the head and base it checked.

For a desktop T3 delegation, first run `node "<absolute CLI path>" worker` alone with no extra arguments from your assigned worktree root. Use the local provider's `hooks/continuity.mjs` two directories above this worker folder. If the hook supplies a different path, use that exact command. If T3CODE_THREAD_ID is absent, insert `--thread "your child thread ID"` before the command. Registration returns your worker ID and pinned models. Repeating it returns the same ID. On recovery run `status`. Never start a main task. Stop if your assignment is missing, revoked or bound to another checkout. Return further delegation to the parent.

If Node is off PATH, use the exact quoted executable and CLI paths from the hook for every call. Start the command with `&` in PowerShell. Omit `&` in Bash.

Desktop reviewers, auditors, testers and verifiers can use native reads, report results and run standalone continuity commands. Without native reads, use `guide worker`, `guide agent` and `guide skill` with the same CLI for the installed instructions. Run `node "<absolute CLI path>" read "src/file.mjs"` alone to inspect a regular file in your assigned checkout. Use a relative path without links or Git metadata.

Run `node "<absolute CLI path>" artifact report.txt "Checks passed"` alone to add a new file through the installed Windows Worker Sandbox. Use a simple filename and up to 4096 UTF-8 bytes of plain text without shell punctuation. Report the returned path. If MXC is unavailable, report the block. Never substitute a shell inspection, patch or direct file write. In an enrolled session use the advertised `artifact({name,text})` tool.

On the ordinary T3 desktop use the same CLI with `verify git diff BASE HEAD`, `verify git show HEAD` or `verify node --test`. Substitute actual revisions. You may list checkout-relative test files after `--test`. The installed MXC runtime runs these commands without network access, with a read-only checkout and private temporary storage. Never ask the operator to pair a backend for these commands.

At milestones, run `save ID "done" "next" "checks and file paths"` with the same CLI. Save new progress and a concrete next action. Use plain double-quoted text without `$` or backticks. Avoid secrets, transcripts and raw tool output. In read-only roles, omit percent signs and shell operators.

The hook asks for a handoff once when native provider context usage reaches 75%. Only a reading below 75% enables another notice. Missing usage and compaction do not trigger a handoff. Never estimate context usage from tool calls.

When the parent or the hook requests a handoff, finish the current safe unit, stop all writers, and run `handoff ID "done" "remaining work and constraints" "checks, changed files, uncommitted changes and blockers"`. This freezes your record until the parent acknowledges it. A worker that lost its checkout generation cannot get it back. Stop and report. Return its HANDOFF JSON to the parent as your final message. Never spawn a replacement yourself. If the CLI is unavailable, give these fields and your branch, commit and checkout directly.

For a desktop review or test assignment, ask the parent to register the target with `require` and arrange any fetch. From the root of your clean assigned worktree, run `git switch --detach HEAD_SHA` alone with the full required commit ID. Confirm the head with the CLI command `verify git rev-parse HEAD`. The switch is blocked if Git sets `core.hooksPath` in any scope. Once you record a run, even an unfinished one, you cannot switch again. Ask the parent for a new verifier to check another head. Report any other required Git changes to the parent.

Run `verify node --test a.test.mjs b.test.mjs` with the files the parent required. A bare run checks only `*.test.mjs` files for host-only declarations and records no evidence. Git inspections also record no evidence. Check which PRs the CLI reports. Starting a required file replaces its previous result across all verifiers, even on interruption. Each required file must exit zero with a readable summary, at least one pass and no failures. Report skips and any other failures. `require` records filenames without checking the suites. A missing or host-only file fails at `verify` and cannot count toward PASS. Tell the parent which host tests need a separate run by an implementation worker.

For Shipping, only a registered independent desktop `review` or `test` worker or a legacy verifier may attest. Run `attest WORKER_ID OWNER/REPO PR_NUMBER TRUNK HEAD_SHA BASE_SHA PASS` with the same CLI in your separate clean worktree at the tested head. PASS+NOTES needs the same runs as PASS. FAIL needs no runs. Report a missing assignment or mismatched checkout to the parent. On ordinary completion or cancellation run `finish ID`.
