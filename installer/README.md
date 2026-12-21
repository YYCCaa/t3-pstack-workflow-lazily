# Install T3 pstack and the protected Windows backend

Use `T3-Pstack-Setup.exe` for a first install or an upgrade. Run it under
the account that runs T3 Code 0.1.16 on Windows x64.
Setup uses existing subscriptions for GPT through Codex, Claude through
Claude Agent, and Gemini through Antigravity. The installer includes
pstack, the provider profiles, Node 26, the protected T3 server and web client,
and the MXC SDK. It needs no previous pstack install.

## Prepare the account

1. Use local NTFS storage with Windows MXC ProcessContainer support. Keep the
   temporary directory, profile and local application data on the same drive.
2. Install Git for Windows in `C:\Program Files\Git` and PowerShell 7.5 or newer.
   Make `pwsh.exe` available on PATH.
3. Open T3 Code once to set up its desktop handler and `~/.t3/bin/t3.cmd`.
   Sign in to the providers you use. Setup uses an existing Codex CLI with
   app-server hook support, Claude Agent, and Antigravity. Keep the Codex
   executable or its npm installation on PATH. Setup does not include provider
   accounts, API keys, T3 desktop or provider CLIs.
4. Finish active assignments and close T3 Code before replacing provider hooks.

## Install once

Double-click **T3-Pstack-Setup.exe** as your usual Windows user. The executable
is unsigned. Compare its SHA-256 with the supplied checksum before running it.
Setup installs the hooks, provider profiles, local MXC runtime and optional
backend, then closes on success. Errors stay visible.

Open **T3 Code** from your usual shortcut. Use your existing local Git projects
and subscription models. There is no Pair step, backend selection or project
import for local worker registration, verification commands or reports.
The hooks load on subsequent launches, including after a reboot. The desktop
does not need the separate server online to run these checks.

Setup recognizes an existing login task by its account, command, recorded
process and loopback listener. It leaves that server running with its current
profile. The desktop uses the new runtime immediately. The separate backend
uses the new release at its next login start. An unknown task or listener
blocks installation before publication.

### Active Poteto tasks on desktop

Keep `/.audit/poteto/` ignored and untracked. Read the guides you need before
`begin`. While a main task is active, provider hooks block arbitrary shell
commands, patches, edits, unknown tools and provider-native delegation.
Use native reads, safe T3 coordination and named worktree workers. The
[desktop main commands](../continuity/README.md#active-desktop-main-chat)
use the installed local MXC runtime for `verify` and `audit` without pairing.
The hooks cover calls reported by the provider. They do not isolate the
entire desktop session. Ordinary chats and enrolled sessions are unchanged.

### Optional separate backend

For host-managed sessions and arbitrary sandbox commands, choose
**Windows Worker Sandbox**. If that connection is missing, use
**T3 Worker Sandbox - Pair** once and confirm `http://127.0.0.1:37731` in T3 Code. The app remembers
the connection. Pair again only if you remove or revoke it or the credential
expires. Add the project to that environment and ignore `/.audit/poteto/` in Git.
Existing desktop threads stay on their original backend.

## Register workers and find reports

In **Windows Worker Sandbox**, the host automatically registers each worker
before launch. Reviewers and testers can run commands with read-only access
to the checkout. Use the [artifact tool](../sandbox/README.md#save-verification-artifacts)
to save a report.

On the ordinary desktop connection, local T3 workers in named roles must use
a separate worktree and a unique client request ID. The worker must run `node "<absolute plugin root>/hooks/continuity.mjs" worker`
alone in its assigned worktree. Use the worker's own provider plugin.
The hook gives this command to the worker. If Node is missing from PATH, use the hook's [registration command](../continuity/README.md#registration)
with the bundled Node executable. Desktop hooks check ownership but do not
isolate arbitrary processes. Desktop verifiers can read checkout files and
[submit single-line reports](../continuity/README.md#desktop-verification-artifacts)
of up to 4096 UTF-8 bytes. They can [inspect Git and run Node tests](../continuity/README.md#desktop-checks)
through MXC. Direct shell commands stay blocked.

Both paths use MXC to create a new file in the original repository.
The returned path is relative to that root.

```text
<auditor-or-tester>/<worker-UUID>/<task-summary>/<UTC-registration-time>/<filename>
```

Reports may appear as untracked files. Keep secrets out of titles and reports.
Choose a new filename for corrections. MXC refuses to replace existing files.
If registration or MXC fails, report the failure. There is no unsandboxed
write fallback.

## Check provider accounts

The protected profile uses `~/.t3-mxc`. Antigravity shares its T3 sign-in through
a junction per instance. Never recursively clean through these junctions.
You can start and pair the backend while Antigravity is signed out.
For a new backend, setup uses each Codex or Claude instance's `homePath`, `CODEX_HOME` or
`CLAUDE_CONFIG_DIR` to select the same account in both environments. It does
not copy API keys or tokens into the protected settings. If setup reports a
conflict, check the named instance in both profiles' `userdata/settings.json`.

Setup enables the T3 Codex plugin through launch arguments and appends the
Claude plugin directory to the T3 instance environment. It leaves an existing
model sheet in place. A new sheet inherits the parent model and keeps automatic
session routing off. The policy enrolls enabled instances without a model list
and retains existing restrictions. Check the available models and startup state
with the [sandbox commands](../sandbox/README.md#use-the-windows-deployment).

## Recover a previous install

Setup reverses its file changes on a handled failure. It keeps versioned
releases and private backups in `%LOCALAPPDATA%\Programs\T3WorkerSandbox`.
Keep the backups private. They can contain your previous provider settings.
If startup fails, check the private logs in `~/.t3-mxc`. Setup restores the
previous task state when possible. If it warns that the task is still active,
check **T3 Worker Sandbox** in Task Scheduler before retrying.

1. Close T3 Code. Set `$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"` and run `pwsh -NoProfile -File "$ops\serve.ps1" Stop`. To undo a first installation,
   also run `pwsh -NoProfile -File "$ops\login-task.ps1" Remove` after it stops.
2. Open the relevant `backups\<run>\changes.json`. Work backward through the
   entries. For each changed path, save the current file or folder elsewhere.
   Restore the corresponding numbered `old` item to `path`. A null `old` means
   setup created the item. Move a junction itself, never its target. Check for
   later edits before replacing settings.
3. For an upgrade, restore the previous launchers and `ops\pstack-release.txt`
   together. Use **T3 Worker Sandbox - Start** after recovery.

## Build and test the executable

Use Node 22.24, Git, Windows .NET Framework 4.8 and the .NET 10 SDK. The
build reads the reviewed `0.1.16-r5` release from the default releases folder.
Pass its directory as the second argument to use a relocated copy with its
dependency junctions reconstructed. The builder checks a pinned digest of all
included runtime files and relative junctions. It skips source maps, the old
absolute-path manifest, old project modules and host operations data.

Run these commands in order from the repository root after staging any new
modules. Use a fresh output directory. The catalog check needs both backends
running with signed-in models for all three providers. For an offline smoke
test, omit `--catalog`.

```powershell
$out = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$exe = Join-Path $out.FullName 'T3-Pstack-Setup.exe'
node installer/build.mjs $exe
node installer/smoke.mjs $exe --catalog
node installer/desktop.test.mjs $exe
Get-FileHash $exe -Algorithm SHA256
```

The builder takes tracked files from the working tree, including the current
preload import graph and the three provider profiles. Rebuild after integrating
changes. Identical input bytes and build tools produce the same executable.
The 16-character release ID names `releases\pstack-<id>`. Setup publishes it
atomically in `ops\pstack-release.txt`.

Both tests run the same executable in temporary homes. They use the local
Codex CLI and real MXC. They skip live task installation, backend startup,
desktop pairing, and model requests.

The smoke test checks the installed files, Codex trust, account selection,
protected registration, repeat installation, upgrade backups, and rollback.
It simulates task startup, including startup while Antigravity is signed out.
With `--catalog`, it compares the signed-in desktop and protected catalogs
and checks the isolated policy for every instance and model. Scripted tester
and auditor sessions verify the path and contents of each report.

The desktop test runs both `review` and `test` workers for each provider
with Node on PATH and with bundled Node, both with and without a Poteto main
record. Ordinary projects also run Git and an attempted write inside MXC.
Each case checks registration and
retries, guide and checkout reads, rejected edits, and create-only reports
in the parent repository.
