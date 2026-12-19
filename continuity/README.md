# Poteto continuity for T3 Code

This local customization targets the three manual-only pstack 3.1.2 installations on this Windows machine. Use Node 22.24 or later. Restart T3 Code after installation so existing provider processes load the new hooks.

## Start a task

| T3 provider | Command |
| --- | --- |
| Codex | `$t3-pstack:poteto-mode` |
| Claude Code | `/t3-pstack:poteto-mode` |
| Gemini via Antigravity | `/poteto-mode` |

Include the goal after the command. The skill tells the agent to start a record and pin the current model sheet. The hooks never create tasks from prompt text. An ordinary chat with no active record gets no continuity instructions.

## What carries over

Checkpoints belong to a single T3 thread on this machine. The hooks use the T3 thread ID or a matching active provider session in T3's read-only local database. Another thread in the same directory cannot resume the task by opening the folder. A portable handoff to another machine does not transfer the local record.

The agent saves its goal, progress, next action, checks, and worker references. Hooks update counters and periodically record the Git branch and HEAD. They do not copy transcripts, stash edits or make commits. The worker's checkout must remain available.

At 75% reported context usage, the hook asks the main agent to checkpoint or the worker to hand off. Hooks also remind agents every 12 observed events and request worker rotation at 32. Codex and Claude use tool and compaction events. Antigravity checks before model invocations. Usage can lag or be unavailable. Agents also check in at milestones.

A worker returns a HANDOFF report with the remaining work. The parent dispatches a fresh worker with that report after the old writer stops. This requires the agents to follow the installed instructions. A hook cannot start a T3 worker itself. A sudden crash can lose progress since the last save.

The agent parks an unfinished task before yielding. Recovery hooks prompt it to read the checkpoint, check the latest user request and resume with the saved model sheet. Completion closes the record. Stop events also close unparked records with no pending children. Codex interrupts and explicit clear events reset activation. Records expire after seven days without an update. Expiry makes the record inactive. It does not erase the stored data.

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
$cli = "$HOME/.codex/plugins/cache/t3-pstack/t3-pstack/3.1.2/hooks/continuity.mjs"
node $cli status
```

To close a stale task, run `node $cli finish <record-id>` with the ID from status. If the shell lacks a thread ID, put `--thread <T3-thread-id>` before the command. A record ID and a T3 thread ID are different.
