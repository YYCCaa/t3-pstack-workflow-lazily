<img src="assets/icon.svg" width="64" height="64" alt="">

# edit-pstack

[Install or upgrade T3 pstack on Windows](installer/README.md) with
`T3-Pstack-Setup.exe`. The installer includes the protected Windows backend
and uses your existing GPT, Claude, and Gemini sign-ins in T3 Code.

This repository tracks the t3-pstack 3.1.2 files. The separate
[`continuity/`](continuity/) installer builds its overlay from the manual
installation. It does not deploy this snapshot.

- `plugin/` contains the full Codex cache entry, including hidden files and binaries.
- Claude and Antigravity apply `profiles/shared/`, then their own directory under
  `profiles/`. Both omit `skills/poteto-mode/agents/openai.yaml`.
- `licenses/` contains the upstream licenses and notices.

## Let agents test the sandbox

Agent-started threads are off by default. With the sandbox running, allow
agents to start protected main sessions in registered local projects.
Live tests use subscription quota and all sandbox limits still apply.

```powershell
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
pwsh -NoProfile -File "$ops\serve.ps1" AgentsOn
& "$HOME\.t3\bin\t3.cmd" thread start --base-dir "$HOME\.t3-mxc" --provider codex --model gpt-6.3-astra --wait --json "<project path>" "<message>"
pwsh -NoProfile -File "$ops\serve.ps1" AgentsOff
```

AgentsOff also ends running sessions started by agents. T3 shows only a general “could not start” message for a refused thread. Find the reason in the newest `%USERPROFILE%\.t3-mxc\worker-*.log`.

## Worker registration

In **Windows Worker Sandbox**, the host registers workers automatically
before launch. MXC isolates their commands. Reviewers and testers can
[create verification reports](sandbox/README.md#save-verification-artifacts)
in the original project.

Open T3 Code normally after setup. Local projects need no pairing or environment
switch. Ordinary chats and active Poteto parents use local
`delegate_task` calls with a named role, a unique `clientRequestId` and
`isolation: "worktree"`. Each desktop worker first runs
`node "<absolute plugin root>/hooks/continuity.mjs" worker` alone in its assigned
checkout. Codex, Claude and Antigravity hooks verify the parent request and
linked Git worktree. Review and test roles are read-only. A Poteto parent can
inspect active workers with `continuity.mjs status`. Registered reviewers and
testers can [add verification artifacts](continuity/README.md#desktop-verification-artifacts)
and [run Git checks and Node tests](continuity/README.md#desktop-checks) through the installed MXC runtime.
Ordinary chats remain outside Poteto. See [registration](continuity/README.md#registration)
for the distinction between assignment checks and MXC process isolation.

Only native provider context usage triggers automatic checkpoint notices.
At 75% the hook asks the main chat to save or the worker to hand off.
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
