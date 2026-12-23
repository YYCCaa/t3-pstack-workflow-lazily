# Windows T3 worker sandbox

This opt-in source integration for T3 v0.1.16 uses your existing T3 subscription sign-ins. It requires no API keys. The policy binds each protected session to a T3 provider instance. MXC enforces the checkout and Git write limits for sandbox commands.

## Use the Windows deployment

Finish or cancel assignments before upgrading because you cannot reuse the same request ID to dispatch an unstarted assignment reserved under the previous policy.

The [Windows installer](../installer/README.md) targets T3 Code 0.1.16. Ordinary desktop projects use the bundled MXC runtime directly for [Git inspection and Node tests](../continuity/README.md#desktop-checks) and create-only reports. They need no pairing. Each local T3 worker must [register its assigned worktree](../continuity/README.md#registration) for assignment checks and checkpoint tracking. For automatic host registration, isolation of arbitrary shell commands and host-controlled commits, select **Windows Worker Sandbox**. It runs on loopback port 37731 with a separate database in `%USERPROFILE%\.t3-mxc`.

After pairing once, sign in to Windows and open T3 Code normally. The **T3 Worker Sandbox** scheduled task starts the protected backend for the signed-in user. T3 reconnects with the saved pairing, even if you open the desktop first. A reboot alone does not require another token. If a credential expires or is revoked, use the pairing shortcut.

The task runs in the background with the user's interactive account. It starts on battery power, ignores duplicate starts and has no time limit. Before starting Node, the launcher sets `UV_THREADPOOL_SIZE=64` so concurrent MXC commands leave threads available for server file operations. The launcher retries unexpected exits up to three times with delays of 5, 15 and 60 seconds. It also retries Antigravity discovery while the network comes online. The local server can still run when a provider is unavailable.

The Windows Start menu contains three optional shortcuts.

* **T3 Worker Sandbox - Pair** asks T3 Code to add the local backend. Accept the desktop confirmation for `http://127.0.0.1:37731`. T3 stores the connection after confirmation.
* **T3 Worker Sandbox - Open** opens the local web client with a fresh one-time pairing link. Use this if a bare address asks for a token. Both shortcuts pass the token locally and grant orchestration read and operate access plus filesystem read access. Each unused link expires in ten minutes.
* **T3 Worker Sandbox - Start** starts the server manually if it is offline.

Open a fresh local thread in the registered project and choose a model in T3. The dedicated profile has a `userdata/poteto-mxc/protected-only` marker. By default, only fresh user-created threads can start a main session. The sandbox checks the project root and T3 projection. It refuses unmanaged sessions, forks, pre-existing native sessions, unknown models and stale children. The global session hook remains off. Keep one active parent per checkout. Finish or hand off its continuity record before starting another.

In this profile an unlisted assignment gets an isolated worktree without extra executables or evidence. A host grant can add programs and evidence for a role and base. The standalone preload without the marker requires a matching assignment entry.

Implementation workers can commit any valid file in their worktree to `refs/heads/workers/<id>/run`. Each request lists the paths to include and the expected tip. The host runs `git fsck --strict` on the proposed tree before it updates the worker branch.

The deployment reuses the desktop's Antigravity instance through a directory junction under `userdata/providers/antigravity`. Sign-in, sign-out and changes to that provider profile affect both environments. Never recursively clean through the junction. Codex and Claude Agent use the existing Windows user's sign-ins. Setup updates the provider plugins and leaves the T3 desktop application intact.

Use PowerShell 7.5 or newer to check the service and the current catalog.

```powershell
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
pwsh -NoProfile -File "$ops\login-task.ps1" Status
pwsh -NoProfile -File "$ops\serve.ps1" Status
pwsh -NoProfile -File "$ops\catalog.ps1"
```

The catalog command uses a 30-second read-only CLI session and prints only the instance, driver, sign-in status, sign-in type and model IDs. If Google account access is still unchecked, use `catalog.ps1 -RefreshAntigravity`.

To take the sandbox offline, finish or cancel active workers, preserve the journal, and run `pwsh -NoProfile -File "$ops\serve.ps1" Stop`. The ordinary desktop backend stays available. An interrupted active assignment requires reconciliation before reuse. A deliberate stop leaves the server offline until the next login or manual start. To also remove automatic startup, run `pwsh -NoProfile -File "$ops\login-task.ps1" Remove` once the task has stopped. Use `Install` to register and start it again.

## What was verified on this machine

On 2026-12-20 the desktop and deployed catalogs matched. A separate diagnostic build made one synthetic request per provider and model. All 31 returned the expected reply using subscription authentication. Codex handled nine GPT models, Claude Max handled fourteen Claude models, and Antigravity handled six Gemini models and two of the same Claude models. The deployment reads the current catalog rather than pinning this list.

The live check exercised T3's bound text generation path for Codex and Antigravity and the sandbox's Claude SDK options for Claude. It sent no project data. It did not ask live models to delegate or edit files. The dedicated T3 integration tests use scripted model output for those operations. The diagnostic callback is absent from the deployed package. Keep `probe-build.mjs` and `live-check.mjs` in a disposable test build only. Rebuild the normal server before staging.

The local evidence is in `.audit/installed-catalog.json`, `.audit/sandbox-catalog.json`, `.audit/live-models.jsonl` and `.audit/deployed-suite.log`. The test suite passed 50 checks, including a separate restart of the packaged preload with its enrollment removed. The server fixture logs are in the directory named by `.audit/matrix-dir`.

## Enroll a provider

Sign in through T3 and check the model picker for the instance you want to enroll. The host uses that instance's current catalog and authentication. A live request uses your subscription and can consume its quota.

| Driver | Sign-in and model selection |
| --- | --- |
| `codex` | Use ChatGPT sign-in for GPT models. |
| `antigravity` | Use personal or business browser sign-in for Gemini and Claude models. The profile must have no global hooks or configured MCP servers. |
| `claudeAgent` | Use a signed-in Claude subscription through the Claude Agent SDK. |

Claude through Antigravity uses the Antigravity profile and options. Enroll `claudeAgent` separately to use the Claude Agent SDK.

### Write the policy

The preload reads `userdata/poteto-mxc/policy.json` under the T3 home. Enrollment stays off when the file is missing or `enabled` is not `true`. Set `agentThreads` to the JSON boolean `true` to also admit fresh agent-created threads. Only that exact value enables them. Run `serve.ps1 AgentsOn` or `serve.ps1 AgentsOff` to change the setting and `serve.ps1 Status` to check it. AgentsOff also ends running sessions started by agents. T3 shows only a general “could not start” message for a refused thread. Find the reason in the newest `%USERPROFILE%\.t3-mxc\worker-*.log`. Keep the policy outside every checkout, approved tool directory, and evidence grant.

This example enrolls one instance of each driver and lets one parent start an implementation worker. Replace the keys under `providers` with your exact T3 instance IDs. Keep the driver names as shown.

```json
{
	"enabled": true,
	"providers": {
		"codex": { "driver": "codex", "verified": true },
		"antigravity": { "driver": "antigravity", "verified": true },
		"claudeAgent": { "driver": "claudeAgent", "verified": true }
	},
	"assignments": [
		{
			"parentThread": "<parent T3 thread ID>",
			"role": "implementation",
			"base": "<full commit hash>",
			"tools": [],
			"evidence": []
		}
	]
}
```

Restart T3 after you add an instance or change its driver. The host checks `enabled`, `verified`, and `models` again on each call, so removing an entry blocks its sessions without a restart.

| Host field | Effect |
| --- | --- |
| `enabled` | Set to `true` to protect every thread that has an active continuity record. A managed thread on an unenrolled provider is refused. Remote dispatch remains unavailable. |
| `providers` | Set `verified` to `true` for each enrolled instance. Omit `models` to allow every available noncustom model on that instance. An array of exact model IDs restricts that catalog. An empty array denies all models. |
| `claudeVerified` | If `providers` is absent, `true` enrolls the default `claudeAgent` instance. Codex and Antigravity have no equivalent. |
| `assignments` | Entries match `parentThread`, `role`, and pinned `base`. Each lists trusted read-only `tools` and approved `evidence` paths. Grant only isolated public snapshots. |
| `replacements` | Map a fresh `requestId` and `parentThread` to a stopped `previous` assignment ID. The new lease preserves the checkout and uses fresh scratch space. |
| `transcripts` | An auditor receives only the `text` snapshot for its `assignmentId`. The host must prepare and redact it. |

The host checks the parent's continuity record, the running child projection, provider instance, driver, model, working directory, and session. It stores assignments and events in `assignments.sqlite`. A missing binding, revoked parent, unsupported provider, or changed generation denies access.

Leave the checkout and journal intact after an unexpected tip or an interrupted active host. An operator must reconcile those cases before reuse. Never move a branch backward or remove an unexplained lock.

### Choose a role, provider, and model

The main session's `delegate_task` requires `task`, `clientRequestId`, and one of these roles. Use the policy name in `assignments`.

| `delegate_task` role | Policy role | Extra tools |
| --- | --- | --- |
| `implementation` | `implementation` | `edit`, `patch`, `commit` |
| `review` | `auditor` | `artifact`, `transcript` |
| `test` | `tester` | `artifact` |

Call `orchestrator_capabilities` with `{}` to list enrolled providers that can run workers. Each entry has a `providerInstanceId` and a `models` array of model IDs. Use `{"search":"gemini"}` to find models outside the short list. If T3 refuses a target, check these IDs and the model options before retrying.

All three roles work with each driver. Choose the provider and model in one of three ways.

- Omit `model` and `target` to use the main session's provider instance and model.
- Set `model` to use another model on the same instance.
- Set `target` to select an exact instance and model. Include `target.options` to set the worker's options, even on the same instance.

For example, use this target if the selected Antigravity instance offers this model and thinking level.

```json
{
	"providerInstanceId": "antigravity",
	"model": "gemini-4-neon",
	"options": { "thought_level": "high" }
}
```

Use the option IDs and values T3 offers for that model. Codex supports `reasoningEffort`, `serviceTier`, and the standard `cyberAccessProgram` setting. Antigravity uses its thinking level. Claude Agent supports model-specific settings such as `effort`, `fastMode`, and `contextWindow`.

The host refuses a request that sets both `model` and `target`, or that names an unenrolled instance or model. It does not fall back to another provider.

### Save verification artifacts

The host registers each worker and checks its lease and MXC policy before exposing tools. It checks the assignment and running child binding on every tool call. A missing registration, a changed role or checkout, or a stale generation stops access.

All workers have `shell`, `read`, `digest`, and `checkpoint`. For reviewers, auditors, and testers, MXC mounts the checkout, Git metadata, and approved evidence read-only. Use the private runtime for temporary build files. Shell commands and their child processes receive no writable project directory.

The shell can run `node`, `powershell`, `cmd`, and `git` by name. Pass double quotes in `cmd` arguments as you would at the command prompt. The guard allows file cleanup and `git worktree list`. MXC still blocks writes outside the session's writable directories and denies network access. Where available, `edit` creates missing parent directories.

Use `artifact` to create a UTF-8 file. Claude Agent calls it `mcp__sandbox__artifact`. The tool description gives the assigned directory under the original project, even for nested delegations. Pass only a filename and the text.

```json
{ "name": "results.md", "text": "The regression test passed.\n" }
```

The result contains the project-relative `path`. For example, an audit can return `auditor/922b5daf-d661-4fa4-bda1-9ae36f668416/check-parser/2026-12-21T09-30-00.000Z/results.md`. The host builds the directory from the canonical role, worker record UUID, a short summary of the task, and the UTC registration time. The `reviewer` alias maps to `auditor`. A replacement gets a new UUID even when it reuses a checkout.

Choose a new name of up to 96 ASCII letters, digits, dots, underscores, or hyphens. Start with a letter or digit. Windows device names and trailing dots are invalid. To correct a report, use another filename. The fixed MXC writer creates one file exclusively and checks its contents. Concurrent calls can add different files. Only one call can claim a given name.

The host pins each directory and rejects reparse points. Protected registration requires a fresh UUID directory. The desktop helper can reopen a previously verified worker's path across calls. Its caller must verify the live registration and original project root each time. Keep the runtime and registry outside the project. Protect both from local processes outside MXC.

Artifact directories can appear as untracked files in the original project. Add local Git exclusions for `/auditor/` and `/tester/` if those directories are reserved for evidence. Avoid secrets in task summaries and reports.

## Main sessions

The same opt-in policy covers an active main continuity record. Start a fresh session on an enrolled provider with the thread's canonical checkout as its working directory. The host refuses an existing unrestricted runtime, a pre-existing native session, a missing projection, or a revoked record. End any running unrestricted turn before activation. The overlay guards new turns and cannot take tools away from a turn already in progress.

Use a local NTFS repository with a real .git directory. Keep the host, registry, and Node runtime outside the project. If Git does not already ignore the audit directory, the host adds `/.audit/poteto/` to the clone's `.git/info/exclude`. It leaves `.gitignore` unchanged. Remove conflicting ignore rules and untrack any audit files before retrying a failed start. It creates .audit/poteto/<record-id>/ with plan.md, decisions.tsv, resume.md, evidence/, and scratch/. Only that subtree and the session's private runtime accept writes. MXC mounts the rest of the checkout and Git read-only. The host checks for links before each operation. Keep other writers out of the audit directory.

The main tool list has `shell`, `read`, `edit`, `patch`, `digest`, `checkpoint`, `orchestrator_capabilities`, `delegate_task`, `task_status`, and `task_cancel`. Claude Agent shows each name with the prefix `mcp__sandbox__`. Main sessions and workers save progress with `checkpoint` at milestones. The host uses the thread credential only for model discovery and task requests. Delegation uses a separate worktree and the host's worker grants. The main cannot publish commits.

### Project checkpoints

Each enrolled session calls `checkpoint` with fresh `done` and `next` fields. The tool atomically replaces `.audit/poteto/<record-id>/checkpoint.json` in the original project. This applies to the main session and to implementation, test and audit workers, including nested workers. Each gets its own record ID. Use `read` with the exact path in the tool description to inspect the saved JSON from a worker worktree. Files survive session shutdown. Keep secrets and raw transcripts out of them.

A fixed program runs under MXC with write access only to that record directory. Ordinary worker shells keep their existing worktree permissions. The host verifies the saved bytes before recording the update in the private registry. The private registry retains progress for recovery, along with ownership and lease state. Project files cannot authorize a session. If the directory is tracked, unignored or redirected, fix the project configuration before retrying.

### Codex and Antigravity sessions

T3 runs the selected instance's text helper on the host in a private temporary directory. The helper has access to the provider sign-in and network. MXC does not isolate the helper itself. Enroll only trusted T3 instances and executables.

Codex runs read-only, ignores user configuration and rules, and disables hooks, plugins, apps, and native tools. The host rejects unexpected events and incomplete turns. Antigravity rejects native tool requests and permission prompts. Each helper returns a structured answer or one tool request. The host checks the session, role, and arguments before invoking a sandbox tool. It sends the result back to the helper for the next step.

These limits apply to both drivers.

- Input is text only. Attachments are refused.
- T3 shows the final answer when the turn completes. It does not stream text, reasoning, or tool output.
- You can interrupt a turn, but you cannot steer it. Approval requests, rollback, forks, and provider handoff are unavailable.
- Each turn allows up to 128 helper calls. Each call has a 180-second timeout. Input including history and tool results is limited to 8 MiB. The serialized reply is limited to 128,000 characters.
- The conversation history exists only in host memory. It contains completed prompts and answers, without tool calls or interrupted turns.
- A protected main keeps this history past T3's usual 30-minute idle limit. Its idle timer uses Node's maximum delay of about 24.9 days. No helper process stays open between turns.

A protected Codex or Antigravity session cannot resume after the session closes or T3 restarts. Start a fresh main session and continue from the audit files and the continuity record. To continue a stopped worker, dispatch a new one through `replacements`. If the host stopped while an assignment was active, reconcile that assignment first.

### Claude Agent sessions

T3's Claude adapter runs the Claude Agent SDK on the host. The SDK keeps the model and supported options from T3. It disables built-in tools, hooks, plugins, and external settings sources. Only the role's sandbox MCP tools are available. After an idle close, a protected main can reopen only the native session it started under the same enrollment. If T3 recovers a lost session by starting a fresh one, only the new session can resume. Restarting the server clears the enrollment binding. T3 may trim the unfinished tail of an interrupted turn within the same session.

A protected Claude main refuses forks and rewinds to an earlier message. After a refused rewind, later turns in that chat fail. Start a new chat.

## Run the local tests

The offline tests need no sign-in or API key. The subscription tests use simulated provider snapshots, a fake Codex executable, and the patched T3 code. The CLI and server fixtures use scripted replies, fixed model IDs, and fake credentials. Their model lists and binary paths apply only to the fixtures.

For the full suites, use Windows x64 with MXC ProcessContainer support, local NTFS, and Git for Windows in `C:\Program Files\Git`. The native fixtures expect these executables.

- Codex uses `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`.
- Antigravity uses `%LOCALAPPDATA%\agy\bin\agy.exe`.

### Prepare the pinned T3 test server

Use a disposable checkout of T3 at `64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff`. Install its locked workspace dependencies. Set `$t3` to its absolute root. From this repository's root, run the following in PowerShell.

```powershell
node --test continuity/*.test.mjs
Set-Location sandbox
npm.cmd ci
$node = (Resolve-Path node_modules/node-win-x64/bin/node.exe).Path
& $node overlay.mjs $t3
$env:T3_MXC_SERVER_ROOT = Join-Path $t3 'apps/server'
```

`overlay.mjs` checks the source revision, rejects unexpected changes to the files it patches, and checks that Node can transform the generated TypeScript. Repeating it with the same inputs is safe.

Run the subscription checks alone from `sandbox` with the same PowerShell variables.

```powershell
& $node --test subscription.integration.mjs
```

To start the patched server yourself, set `T3_MXC_SERVER_ROOT` and use `node --import <absolute-preload-URL>`. Use an isolated T3 home and test user. Never add the preload to global Node options.

### Run the four sandbox suites

Stay in the `sandbox` directory. These suites use the locked Node 24 runtime.

```powershell
foreach ($suite in 'test', 'test:codex', 'test:gemini', 'test:t3') {
	npm.cmd run $suite
	if ($LASTEXITCODE) { throw "Sandbox suite failed: $suite" }
}
```

| Suite | Coverage |
| --- | --- |
| `test` | Host assignments, main sessions, Git publication, and MXC denials |
| `test:codex` | The installed Codex CLI in its container with scripted Responses events |
| `test:gemini` | The installed Antigravity CLI in its container with scripted Gemini replies |
| `test:t3` | Subscription selection, protected Codex CLI arguments, SDK tools, preload, role bindings, and native fixtures |

The MXC fixtures create a repository and linked checkouts under the system temp directory. File denials, loopback denial, aborts, and Git publication use the installed Windows runtime. An unavailable backend fails those tests.

### Run the T3 server tests

Set `$env:T3_TEST_DEDICATED = '1'` before the commands below to exercise protected-only startup from a projected user thread. The test creates a temporary project row and supplies the test checkout to T3's replay harness. T3 creates the parent and child thread projections. The Codex and Antigravity tests exercise the subscription tool loop with a scripted generator. Claude uses the SDK and a loopback fixture. Omit the variable to exercise the earlier relay with a pre-existing main record.

The server tests need Node 26 on `PATH`. The pinned T3 source specifies 26.14.0. Set `$node26` to the directory that contains its `node.exe`. Set `$claude` to the installed Claude executable. The following path is the native installer's location.

Start with the nine default cases. The parent omits `target` when it calls `delegate_task`. The worker inherits the parent's provider instance and model.

```powershell
$env:PATH = "$node26;$env:PATH"
if ((node --version) -notlike 'v26.*') { throw 'Expected Node 26' }
$claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
$env:T3_TEST_CHILD_DRIVER = $null
foreach ($provider in 'codex', 'antigravity', $claude) {
	foreach ($role in 'implementation', 'tester', 'auditor') {
		node server-test.mjs $env:T3_MXC_SERVER_ROOT $provider $role
		if ($LASTEXITCODE) { throw "T3 sandbox check failed: $provider $role" }
	}
}
```

The second argument selects the parent. Use `codex`, `antigravity`, or the absolute Claude path. Their fixture models are `gpt-5.4`, `gemini-4-neon`, and `claude-opus-4-6`, respectively.

Set `T3_TEST_CHILD_DRIVER` to `codex`, `antigravity`, or `claudeAgent` to send an explicit `target` with the worker's `providerInstanceId` and `model`. A Claude worker with a different parent needs `T3_TEST_CLAUDE`. Run all six cross-provider implementation cases in the same PowerShell session.

```powershell
$env:T3_TEST_CLAUDE = $claude
$parents = @{ codex = 'codex'; antigravity = 'antigravity'; claudeAgent = $claude }
try {
	foreach ($parentDriver in $parents.Keys) {
		foreach ($childDriver in $parents.Keys) {
			if ($parentDriver -eq $childDriver) { continue }
			$env:T3_TEST_CHILD_DRIVER = $childDriver
			node server-test.mjs $env:T3_MXC_SERVER_ROOT $parents[$parentDriver] implementation
			if ($LASTEXITCODE) { throw "T3 sandbox check failed for $parentDriver to $childDriver" }
		}
	}
} finally {
	$env:T3_TEST_CHILD_DRIVER = $null
	$env:T3_TEST_CLAUDE = $null
}
```

The test enrolls only the selected providers in its temporary policy and T3 registry. It uses fake API keys and a test T3 credential scoped to the parent. The test preload checks the selected Codex and Antigravity URLs, keys, and models. It sends the requests to a local fixture and allows control calls only to the test T3 MCP endpoint. The Claude SDK uses the fixture's local Messages endpoint. The installed CLIs and MXC run real commands. The fixture scripts the model responses.

Run these checks serially. Each one adds the same temporary test file beside T3's existing MCP integration test, then removes that file if unchanged. Each run also creates a separate temporary T3 home, a repository, a file-backed T3 database, and one parent task. It leaves the printed temporary home for inspection.

Each server test checks the full delegation.

1. The parent writes `.audit/poteto/<record-id>/plan.md`. MXC blocks its attempt to edit a tracked file and its shell write to `.git/HEAD`.
2. The host sends the parent's `orchestrator_capabilities`, `delegate_task`, `task_status`, and `task_cancel` requests over loopback HTTP to T3's MCP server. The sandboxed tools have no loopback access.
3. The MCP target, delegation result, and T3 subagent projection identify the selected worker. Both thread projections and provider sessions match their respective drivers and models. The active Poteto record and worker tools match the requested role. Only Claude tools use the `mcp__sandbox__` prefix.
4. An implementation child can edit, patch, and write through the shell in its separate worktree. A verifier creates an artifact and fails to replace it. MXC blocks its shell writes to both checkouts.
5. Status identifies the working child, its provider, and its model. Cancellation returns `cancel_requested` for the same task.
6. The parent's final answer reaches the T3 projection. The host has revoked the child's access and released the worker record. The test reads both project checkpoints again and includes them in `verification.json`.
7. The dedicated default implementation cases shorten T3's idle timers. A second turn checks that Claude reopened its session and that Codex and Antigravity kept their history.

Each temporary home's `verification.json` records the parent and child drivers, models, adapters, worker role, branch, both tool lists, per-call error flags, and task states. `explicitTarget` indicates whether the parent supplied a target. `target` records the target T3 received over MCP, including the resolved default.

## Run the game workflow

This game fixture exercises Claude Agent only.

The tester copies the read-only worktree into its private runtime before the build. Build products, saves, and frame captures stay in that copy.

The design names the Godot launcher. This fixture targets the matching AiFactoryGame solution, its scene test and its 1440 by 810 input coordinates. Use a fresh, private output directory outside the game source. Supply the absolute path of the Godot .NET console executable as `$engine`. The host needs .NET 10 and a trusted, populated local NuGet cache. The runner copies cached packages into an offline feed and compares them with their local SHA-512 files. Use a dedicated cache without unrelated private packages.

```powershell
& $node game.mjs C:\AiFactoryGame $engine $output
& $node game-check.mjs $output $runId
```

Use the printed `workerId` for `$runId`. The runner clones the source without hard links and creates a linked worktree there. The design's launcher link is relative to the game repository. The runner drives the frame protocol directly from a foreground process and does not invoke `tools/play.ps1`. The check records a Windows process snapshot, reads both saves and eight frame receipts, then tests access to the save and runtime caches from another MXC checkout. A separate running Godot instance prevents a clean result. Verify reload visually by checking that the pause menu closes after the reload click. The save files alone cannot prove that reload succeeded. Keep the output private. It contains source, packages, worktrees, screenshots and diagnostics.

To repeat this workflow through the enrolled T3 test server, use the same private output directory. The test clones its game snapshot into a new temporary home and grants read access to the offline feed, the foreground driver and the two installations. The scripted model requests one shell call through the real Claude adapter. Set `$testHome` to the printed `home` directory before checking the result.

```powershell
node server-test.mjs $env:T3_MXC_SERVER_ROOT $claude tester $output $engine
& $node game-check.mjs $testHome --server
```

## Earlier fixture results

These results predate create-only artifacts. For the current policy, run the local tests above. The catalog fixture exercises the shared tool bindings with scripted requests and checks the files that MXC creates.

The earlier local relay run passed all nine default provider and role pairs. The ignored `.audit/poteto/2faada07-c646-4d48-b812-854832ba28f3/evidence/matrix.json` holds those results.

The dedicated profile passed all 15 [T3 server tests](#run-the-t3-server-tests). Each of the three drivers delegated to its own implementation, tester and auditor workers. All six cross-driver directions passed with the implementation role. Each run writes its own `verification.json`.

The offline tests cannot verify a subscription's current model access or packaged app startup. A live check uses an enrolled, signed-in T3 instance without the test preload. Check the selected instance, model, options, and role tools on a fresh protected turn.

| Gate | Local evidence | Limits and follow-up checks |
| --- | --- | --- |
| Registration and startup | For each provider, an enrolled parent delegated, checked, and cancelled one implementation, auditor, and tester task over T3 MCP HTTP. Host tests cover all three workers together, duplicates, interrupted registration, failed startup, and pending cancellation. | Verify live account startup, session restart, and revocation in the packaged app. |
| Provider tools | Each installed CLI completed its turns with the expected tools for each role. The parent wrote its plan. The parent's tracked file and Git HEAD stayed intact. | Verify the installed configuration and provider-side writes outside the generated test environment. Repeat the suites after a CLI update. |
| Model requests | The subscription tests check instance and model selection, options, CLI arguments, tool validation, and cancellation. All 31 signed-in routes replied with default options. | The live checks do not exhaust option combinations or test model-driven delegation. Repeat after catalog or entitlement changes. |
| Filesystem | Tests cover nested processes, the Git pointer, hard links, junctions, named streams, open-file replacement, loopback, and private caches. | Validate every approved installation and evidence path. A host-created hard link can defeat path isolation, so protect the checkout from concurrent outside writers. |
| Git | Tests cover concurrent MXC commits, explicit file selection, private indexes, and an unchanged parent. They interrupt publication on both sides of the ref update. Cancellation after publication reconciles the index before a dirty handoff. | An unexplained tip or loss of the active host requires operator reconciliation. Repository-specific validation and signatures require separate verification. |
| Game, Claude only | The enrolled T3 tester and standalone worker both completed restore, build, 71 simulation tests, one scene test, Vulkan frames, save, reload, and quit. A second assignment could not access the save or caches. The later process snapshot found zero Godot processes. | The tests use an offline feed and report a .NET workload verification warning. Repeat on any new GPU or toolchain before granting access. |
| Audit and handoff | Tests cover a scoped fixture transcript, snapshot digest, dirty worktree recovery, and stale session rejection. | Verify production evidence provenance, transcript redaction, and provider handoff. |

The test procedure requires no installation into the live app or plugin. The earlier relay overlay passed all 59 upstream orchestration and session-manager tests with enrollment off. Native `effect-tsgo` 7.0.2 with `--noEmit -p apps/server` produced byte-identical logs for that overlay and the clean source. Both reported four existing errors across `WorkflowStore.ts`, `TanStackSourcePullRequestProvider.ts`, and `tanStackSourceJson.ts`.
