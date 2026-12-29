# Install T3 pstack on Windows

Use `T3-Pstack-Setup.exe` for a first install or upgrade on Windows x64.
Run it under the account that runs T3 Code 0.1.16. Setup installs the
plugin and provider hooks for Codex, Claude Agent, and Antigravity.
It uses your existing GPT, Claude, and Gemini subscriptions.

## Prepare the account

1. Use local NTFS storage. Keep the temporary directory, profile, and local
   application data on the same drive.
2. Put Git for Windows on PATH.
3. Open T3 Code once to set up `~/.t3/bin/t3.cmd`. Sign in to the providers
   you use. Setup needs a Codex CLI with app-server hook support. Keep the
   executable or its npm installation on PATH, or set the instance's
   `binaryPath`. Setup does not include T3 Code or provider CLIs.
4. Finish active assignments and close T3 Code before replacing hooks.

## Install or upgrade

Compare the unsigned executable's SHA-256 with the supplied checksum.
Double-click **T3-Pstack-Setup.exe** as your usual Windows user. Setup closes
on success and leaves errors visible. Reopen T3 Code from your usual shortcut.

Setup merges provider settings in `~/.t3/userdata/settings.json`. It enables
the Codex plugin through launch arguments, verifies hook trust with Codex,
and appends the Claude plugin directory to each enabled Claude instance.
Antigravity gets a plugin in each enabled instance's profile.

For Codex and Claude, check the named instance if Setup reports a conflict.
Its `homePath` and its `CODEX_HOME` or `CLAUDE_CONFIG_DIR` must agree when both
are set. Without either, Setup uses the account environment or the default
home. Setup preserves an existing model sheet. A new sheet inherits the
parent model and keeps the automatic session hook off.

Setup stores releases under `%LOCALAPPDATA%\Programs\T3Pstack`. If Node 22
or later is unavailable on PATH, the hooks use the release's `bin\node.exe`.
An upgrade replaces older provider hooks and leaves the old installation
and its login task alone. See [worker registration](../continuity/README.md#registration)
for the command to run with either Node installation.

## Recover a previous install

Setup reverses its file changes on a handled failure. Keep backups private.
They can contain provider settings.

1. Close T3 Code. Open the relevant `backups\<run>\changes.json` under
   `%LOCALAPPDATA%\Programs\T3Pstack`.
2. Work backward through the entries. Check for later edits and save each
   current file or folder elsewhere before replacing it.
3. Restore each numbered `old` item to `path`. A null `old` means Setup
   created that item. Keep the versioned releases used by restored hooks.

## Build and test the executable

Use Node 22.24 or later for Windows x64, Git, Windows .NET Framework 4.8,
and the .NET 10 SDK. The builder bundles the exact Node executable running
the build, so use a trusted Node installation. It records the SHA-256 of
`bin/node.exe` and each packaged file in `manifest.json`. The first 16
hexadecimal digits of the manifest hash name `releases\pstack-<id>`.
Setup publishes this ID in `pstack-release.txt`.

Stage new files first. The builder reads tracked plugin, profile, and license
files from the working tree. Identical input bytes and build tools produce
the same executable.

```powershell
$out = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$exe = Join-Path $out.FullName 'T3-Pstack-Setup.exe'
node installer/build.mjs $exe
node installer/smoke.mjs $exe
node installer/desktop.test.mjs $exe
Get-FileHash $exe -Algorithm SHA256
```

Both tests run Setup with `--isolated` in temporary homes and use the local
Codex CLI. The smoke test checks installed files, Codex trust, account
selection, repeat installation, upgrades, backups, and rollback.
The desktop test runs review and test workers for all three providers with
system and bundled Node, with and without a Poteto main record. It checks
registration, retries, guide and checkout reads, and rejected edits.
