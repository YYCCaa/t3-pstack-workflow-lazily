<img src="assets/icon.svg" width="64" height="64" alt="">

# edit-pstack

[Install or upgrade T3 pstack on Windows](installer/README.md) with
`T3-Pstack-Setup.exe`. The installer sets up provider hooks and uses
your existing GPT, Claude, and Gemini sign-ins in T3 Code.

This repository tracks the t3-pstack 3.1.2 files. The separate
[`continuity/`](continuity/) installer builds its overlay from the manual
installation. It does not deploy this snapshot. After changing the overlay, run
`node continuity/snapshot.mjs` to rebuild `plugin/` and `profiles/`.

- `plugin/` contains the full Codex cache entry, including hidden files and binaries.
- Claude and Antigravity apply `profiles/shared/`, then their own directory under
  `profiles/`. Both omit `skills/poteto-mode/agents/openai.yaml`.
- `licenses/` contains the upstream licenses and notices.

## Remove an older Windows Worker Sandbox installation

Upgrade the desktop hooks first. Setup leaves the old installation alone.
From `%LOCALAPPDATA%\Programs\T3WorkerSandbox`, run
`.\ops\serve.ps1 Stop`, then `.\ops\login-task.ps1 Remove` in PowerShell.
Remove the old shortcuts and program folder after the service stops.
**Never delete recursively through `~/.t3-mxc`.** It contains junctions to
real Antigravity profiles. Remove the junctions as links before removing
the remaining files.

## Worker registration

A T3 project folder should contain a bare `.git`, worktrees created from remote
main and `.audit/` for orchestration. Existing checkouts also work. See the
[setup commands](continuity/main.md#project-layout).

Desktop chats use local `delegate_task` with a named role, a unique
`clientRequestId` and no `isolation` option. Each worker first runs
`node "<absolute plugin root>/hooks/continuity.mjs" worker` alone.
[Registration](continuity/README.md#registration) creates a worktree for an
implementer and a private working folder for each other role. The folder
name comes from the worker thread ID. Use the returned `active.cwd`.

The Claude, Codex and Antigravity hooks refuse common production writes
by an active Poteto orchestrator. They also check worker write destinations.
Ordinary chats stay outside Poteto. Hooks cannot isolate arbitrary processes.

Only native provider context usage triggers automatic checkpoint notices.
At 75% of the autocompaction window, the hook asks the main chat to save or the worker to hand off.
[Checkpoint behavior](continuity/README.md#what-carries-over) covers missing
usage and manual saves.

## Check the deployment

Run `node scripts/check-deployment.mjs` with Node.js 22 or later. It reads
the following directories and exits nonzero for missing, extra, or changed files.

- Codex uses `~/.codex/plugins/cache/t3-pstack/t3-pstack/<version>/` from the tracked Codex manifest.
- Claude uses `~/.local/share/t3-pstack/plugin/`.
- Antigravity uses the single match for `~/.t3/userdata/providers/antigravity/*/config/plugins/t3-pstack/`.

## Record a new version

1. Inspect the new deployments for secrets, local state, and links. Replace
   `plugin/` with the new Codex tree and refresh `licenses/` from upstream.
2. Keep only differing files in the profiles. Update the checker if omissions
   change. Update the version above and rerun the check.
3. Stage the snapshot and documentation with `git add -- plugin profiles licenses README.md scripts/check-deployment.mjs`.
   Review `git diff --cached --stat` and `git diff --cached` before committing.
   Use `git diff <older-commit> HEAD -- plugin profiles` to compare versions.
