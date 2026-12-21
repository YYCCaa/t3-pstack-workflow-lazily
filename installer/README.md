# Install T3 pstack and the protected Windows backend

Use the Windows x64 account that runs T3 Code 0.1.16. The installer includes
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
4. Finish active assignments and close T3 Code. For upgrades, use the **old**
   launcher to stop the protected backend.

```powershell
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
pwsh -NoProfile -File "$ops\serve.ps1" Stop
pwsh -NoProfile -File "$ops\login-task.ps1" Status
```

Wait for the task to leave **Running** or **Queued** before retrying setup.
Setup checks for a running backend, an active task and a listener on port
37731 before changing your files. Setup never stops the backend.

## Install and connect

1. Check the supplied SHA-256 with `Get-FileHash`. The executable is unsigned.
2. Double-click **T3-Pstack-Setup.exe** as the signed-in user. Setup installs
   the profiles, trusts the bundled Codex hooks, and starts the **T3 Worker
   Sandbox** login task. Wait for **Setup complete**. Setup checks that the task
   is running and the new release answers on loopback. It prints the location
   of any backups.
3. Restart T3 Code. For the first connection, select **T3 Worker Sandbox - Pair**
   in Start. Confirm the desktop prompt for `http://127.0.0.1:37731`. An unused
   link expires after ten minutes. Use the shortcut again to renew it.
4. In **Windows Worker Sandbox**, add the local Git project. Ignore
   `/.audit/poteto/` in Git. Start a fresh thread and choose an available
   subscription model. The protected host registers workers and applies MXC
   isolation. On the ordinary desktop connection, each delegated Poteto worker
   must run `node "<plugin-root>/hooks/continuity.mjs" worker` in its assigned
   worktree before starting work. If Node is missing from PATH, use the
   bundled executable in `releases\pstack-<id>\bin\node.exe`.

The protected profile uses `~/.t3-mxc`. Antigravity shares its T3 sign-in through
a junction per instance. Never recursively clean through these junctions.
You can start and pair the backend while Antigravity is signed out.
Setup uses each Codex or Claude instance's `homePath`, `CODEX_HOME` or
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

1. Close T3 Code and stop the protected backend. To undo a first installation,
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

Run these commands from the repository root after staging any new modules.

```powershell
$exe = Join-Path $env:TEMP 'T3-Pstack-Setup.exe'
node installer/build.mjs $exe
node installer/smoke.mjs $exe
```

The builder takes tracked files from the working tree, including the current
preload import graph and the three provider profiles. Rebuild after integrating
changes. Identical input bytes and build tools produce the same executable.
The 16-character release ID names `releases\pstack-<id>`. Setup publishes it
atomically in `ops\pstack-release.txt`.

The smoke test runs the generated executable in disposable homes. It checks
the installed trees, Codex trust, subscription policy, protected worker
registration, repeat installation, upgrade backups and rollback on a redirected
path. It uses the local Codex CLI and creates shortcuts inside the test home.
It simulates task startup and rollback. It skips live backend startup, desktop
pairing and model calls.
Use a test machine with Node 22 or later on PATH for byte-for-byte plugin
comparison. On a machine without Node, setup writes the bundled executable path
into the provider hook commands.

To check signed-in models, run `node installer/smoke.mjs $exe --catalog` with
the desktop and protected backends already running. The check requires matching
catalogs and verifies that the isolated installation policy enrolls each
instance and model. The extracted Node runs local tester and auditor fixtures
with scripted replies. It verifies each report's path and contents in the
temporary parent checkout. It sends no model requests.
