import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import { subscriptionEdits } from './subscription-overlay.mjs'

const root = resolve(process.argv[2])
const version = '64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff'
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
if (git('rev-parse', 'HEAD') !== version) throw Error('Expected T3 v0.1.16')
const src = 'apps/server/src/'
const changes = new Map()
function edit(file, replacements, imports) {
  const path = src + file + '.ts'
  const original = git('show', 'HEAD:' + path)
  let output = original
  for (const [before, after] of replacements) {
    if (output.split(before).length !== 2) throw Error('Unexpected T3 source at ' + file + ': ' + before)
    output = output.replace(before, () => after)
  }
  const prefix = file.includes('/Adapters/') ? '../../' : '../'
  output = (imports ?? 'import { workerSandbox } from "' + prefix + 'workerSandbox.ts";') + '\n' + output + '\n'
  const current = readFileSync(join(root, path), 'utf8').replaceAll('\r\n','\n').trim()
  if (current !== original && current !== output.trim()) throw Error('Local modifications in ' + file)
  changes.set(path, output)
}

edit('mcp/OrchestratorMcpService', [
  ['const scope = yield* requireThreadScope(callerScope, "delegate_task");',
   'const scope = yield* requireThreadScope(callerScope, "delegate_task");' +
   '\n        if (workerSandbox.managed(scope.thread.threadId)) return yield* failure("invalid_request", "Remote MXC delegation unavailable.");'],
  ['let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;\n      if (\n        input.isolation === "worktree" &&',
   'const sandboxed = yield* Effect.tryPromise({\n' +
   '        try: () => workerSandbox.reserve({ parentThread: scope.thread.threadId, commandId,\n' +
   '          requestId: key, goal: input.task, role: input.role, instanceId: target.modelSelection.instanceId,\n' +
   '          model: target.modelSelection.model, isolation: input.isolation }),\n' +
   '        catch: (error) => failure("invalid_request", errorMessage(error)),\n' +
   '      });\n' +
   '      let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;\n      if (\n        !sandboxed && input.isolation === "worktree" &&'],
  ['} else if (input.isolation === "worktree" && !isRetryOfAcceptedDelegation) {',
   '} else if (!sandboxed && input.isolation === "worktree" && !isRetryOfAcceptedDelegation) {'],
  ['              completionWake: input.mode === "wait" ? "settled_only" : "always",\n            })\n            .pipe(',
   '              completionWake: input.mode === "wait" ? "settled_only" : "always",\n            })\n            .pipe(\n' +
   '              Effect.tapError(() => sandboxed && !isRetryOfAcceptedDelegation\n' +
   '                ? Effect.promise(() => workerSandbox.cancel("thread:delegated-task:" + encodeURIComponent(commandId)))\n' +
   '                : Effect.void),'],
  ['const stopChild = Effect.gen(function* () {\n        const commandId = stableCommandId({ scope, requestKey: key, operation: "cancel-task" });',
   'const stopChild = Effect.gen(function* () {\n' +
   '        yield* Effect.promise(() => workerSandbox.cancel(childThreadId));\n' +
   '        const commandId = stableCommandId({ scope, requestKey: key, operation: "cancel-task" });'],
])
edit('orchestration-v2/Orchestrator', [
  ['capabilities.sessions.supportsMultipleProviderThreadsPerSession\n          ? Effect.succeed(',
   'capabilities.sessions.supportsMultipleProviderThreadsPerSession && !workerSandbox.managed(input.threadId)\n          ? Effect.succeed('],
  ['...(command.workspaceStrategy === undefined ? {} : { branch: null, worktreePath: null }),',
   '...(command.workspaceStrategy === undefined ? {} : { branch: null, worktreePath: null }),\n' +
   '        ...workerSandbox.workspace(childThreadId),'],
])
edit('orchestration-v2/ProviderSessionManager', [
  ['import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";',
   'import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";\n' +
   'import { protectedAdapter } from "../workerSandbox.ts";'],
  ['const existing = (yield* Ref.get(sessions)).get(key);',
   'const existing = (yield* Ref.get(sessions)).get(key);\n' +
   '              yield* Effect.promise(() => workerSandbox.prepare(input, existing !== undefined));\n' +
   '              const protectedWorkspace = workerSandbox.workspace(input.threadId);\n' +
   '              if (existing) {\n' +
   '                if (protectedWorkspace && (!existing.attachedThreadIds.has(input.threadId) || existing.attachedThreadIds.size !== 1))\n' +
   '                  throw new Error("Protected sessions cannot be shared");\n' +
   '                workerSandbox.adapter(input, undefined);\n' +
   '              }'],
  ['const adapter = yield* lookupAdapter(target);',
   'const registered = yield* lookupAdapter(target);\n' +
   '              const selected = workerSandbox.adapter(input, registered);\n' +
   '              const adapter = "protected" in selected\n' +
   '                ? protectedAdapter(selected.driver, mcpSessions, idAllocator.derive, protectedWorkspace?.main === true, registered)\n' +
   '                : selected;\n' +
   '              const guardSandbox = workerSandbox.guard(input.threadId, input.providerSessionId);'],
  ['const exposedRuntime = decorateRuntime(runtime, eventSubscribers);',
   'const exposedRuntime = decorateRuntime(runtime, eventSubscribers, guardSandbox);'],
  ['      ): ProviderAdapter.ProviderAdapterV2SessionRuntime => {\n        const providerSessionId = runtime.providerSessionId;',
   '        guardSandbox: (thread: string) => void,\n      ): ProviderAdapter.ProviderAdapterV2SessionRuntime => {\n        const providerSessionId = runtime.providerSessionId;'],
  ['// Failed or stopped starts may omit turn.terminal;',
   'Effect.tap(() => Effect.sync(() => guardSandbox(input.threadId))),\n            // Failed or stopped starts may omit turn.terminal;'],
  ['const prepared = yield* prepareMcpSession(\n                input.threadId,',
   'const prepared = protectedWorkspace && !protectedWorkspace.main ? { issued: false, mcpCredentialId: undefined } : yield* prepareMcpSession(\n                input.threadId,'],
])
edit('orchestration-v2/Adapters/ClaudeAdapterV2', [
  ['const { mcpServers, ...sdkOptions } = input.options;',
   'const { mcpServers, ...sdkOptions } = workerSandbox.claude(input, hostEnvironment);'],
])
subscriptionEdits(edit)
for (const name of ['workerSandbox.ts', 'sandboxGeneration.ts']) {
  const entry = src + name
  const module = readFileSync(new URL('./' + name + '.txt', import.meta.url), 'utf8')
  try {
    if (readFileSync(join(root, entry), 'utf8') !== module) throw Error('Existing sandbox entry')
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  changes.set(entry, module)
}
for (const source of changes.values()) stripTypeScriptTypes(source, { mode: 'transform' })
for (const [name, data] of changes) writeFileSync(join(root, name), data)
console.log('Prepared', [...changes.keys()])
