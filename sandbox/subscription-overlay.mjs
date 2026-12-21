// Only the pinned helpers receive these changes. Ordinary T3 operations retain their defaults.
const helpers = 'import { SandboxReply, withSandboxRunner } from "../sandboxGeneration.ts";'

export function subscriptionEdits(edit) {
  edit('orchestration-v2/ProviderAdapterRegistry', [
    ['...adapter,\n              openSession:', '...adapter,\n              ...sandboxBinding(instance, instances.getInstance),\n              openSession:'],
    ['if (!adapter.checksVersionAtHandshake) {', `if (instance.driverKind === "claudeAgent" && workerSandbox.managed(input.threadId)) {
                    const { auth, models } = yield* instance.snapshot.getSnapshot;
                    if (!instance.enabled || instance.instanceId !== input.modelSelection.instanceId ||
                        auth.status !== "authenticated" || !auth.type ||
                        ["apiKey", "customEndpoint", "bedrock"].includes(auth.type) ||
                        !models.some(m => !m.isCustom && m.slug === input.modelSelection.model)) {
                      return yield* new ProviderSetupError({ instanceId, operation: "session", detail: "Unavailable Claude subscription model" });
                    }
                  }
                  if (!adapter.checksVersionAtHandshake) {`],
  ], `import { sandboxBinding } from "../sandboxGeneration.ts";
import { workerSandbox } from "../workerSandbox.ts";`)

  edit('textGeneration/CodexTextGeneration', [
    ['    cwd,\n    prompt,', '    cwd: requestedCwd,\n    prompt,'],
    ['const resolved = resolveRuntime', `const sandbox = Object.is(outputSchemaJson, SandboxReply);
      const cwd = sandbox ? yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-mxc-codex-" }).pipe(
        Effect.mapError((cause) => new TextGenerationError({ operation, detail: "Private workspace unavailable", cause })),
      ) : requestedCwd;
      const resolved = resolveRuntime`],
    ['const model =\n        matchedModel ??', `if (sandbox && !models.some(m => m.slug === requestedModel && !m.isCustom)) {
        return yield* new TextGenerationError({ operation, detail: "Unavailable Codex subscription model" });
      }
      const descriptors = models.find(m => m.slug === requestedModel)?.capabilities?.optionDescriptors;
      const effort = descriptors?.find(d => d.id === "reasoningEffort");
      if (sandbox && modelSelection.options?.some(({ id, value }, index, all) => {
        const descriptor = descriptors?.find(d => d.id === id);
        return all.findIndex(o => o.id === id) !== index ||
          !["reasoningEffort", "serviceTier", "cyberAccessProgram"].includes(id) ||
          (id === "cyberAccessProgram" && value !== "standard") ||
          descriptor?.type !== "select" || !descriptor.options.some(o => o.id === value);
      })) return yield* new TextGenerationError({ operation, detail: "Invalid Codex subscription option" });
      const model = sandbox ? requestedModel :
        matchedModel ??`],
    ['DEFAULT_TEXT_GENERATION_REASONING_EFFORT;', '(sandbox && effort?.type === "select" ? effort.currentValue : undefined) ?? DEFAULT_TEXT_GENERATION_REASONING_EFFORT;'],
    ['const launchArgs = resolveCodexLaunchArgs', 'const launchArgs = sandbox && !resolved ? "" : resolveCodexLaunchArgs'],
    ['resolved || fellBack ? undefined', '(resolved && !sandbox) || fellBack ? undefined'],
    ['const enabledMcpServers = yield* listEnabledMcpServers', `if (sandbox) {
        for (const key of Object.keys(env)) {
          if (/^(OPENAI_API_KEY|OPENAI_BASE_URL|CODEX_API_KEY|CODEX_ACCESS_TOKEN|OPENAI_ACCESS_TOKEN|AZURE_OPENAI_API_KEY)$/i.test(key))
            delete (env as NodeJS.ProcessEnv)[key];
        }
      }
      const enabledMcpServers = sandbox ? [] : yield* listEnabledMcpServers`],
    ['...CODEX_NO_PLUGIN_ARGS,\n          ...(mcpServersOff', '...(sandbox ? CODEX_NO_PLUGIN_ARGS.slice(2) : CODEX_NO_PLUGIN_ARGS),\n          ...(mcpServersOff'],
    ['"--config",\n          "features.codex_hooks=false",', '...(sandbox ? [] : ["--config", "features.codex_hooks=false"]),'],
    ['...codexThreadSourceArgs(snapshot, operation),', `...(sandbox ? [
            "--ignore-user-config", "--ignore-rules", "--json",
            ...(!resolved ? ["-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"'] : []),
            "-c", 'web_search="disabled"', "-c", "agents.enabled=false",
            ...["shell_tool", "unified_exec", "multi_agent", "multi_agent_v2", "code_mode",
              "view_image", "image_generation", "memories", "goals", "sleep_tool",
              "skill_mcp_dependency_install", "default_mode_request_user_input", "send_message_to_user_async",
              "browser_use", "browser_use_external", "computer_use", "in_app_browser", "shell_snapshot",
              "remote_plugin", "plugin_sharing", "tool_suggest",
              "standalone_web_search", "incremental_tools", "incremental_tools_legacy"]
              .flatMap(name => ["-c", "features." + name + "=false"]),
          ] : codexThreadSourceArgs(snapshot, operation)),`],
    ['env,\n        cwd,\n        shell: spawnCommand.shell,', 'env,\n        ...(sandbox ? { extendEnv: false } : {}),\n        cwd,\n        shell: spawnCommand.shell,'],
    ['if (exitCode !== 0) {', `if (sandbox && exitCode === 0) {
        let completed = false;
        for (const line of stdout.split("\\n").filter(line => line.trim())) {
          const event = JSON.parse(line);
          if (event.type === "turn.completed") completed = true;
          else if (event.type !== "thread.started" && event.type !== "turn.started" &&
              !(["item.started", "item.completed", "item.updated"].includes(event.type) &&
                ["agent_message", "reasoning"].includes(event.item?.type))) {
            return yield* new TextGenerationError({ operation, detail: "Unexpected Codex event" });
          }
        }
        if (!completed) return yield* new TextGenerationError({ operation, detail: "Incomplete Codex turn" });
      }
      if (exitCode !== 0) {`],
    ['Effect.flatMap(decodeOutput),', `Effect.flatMap((text) => decodeOutput(text, Object.is(outputSchemaJson, SandboxReply) ? { onExcessProperty: "error" } : undefined)),`],
    ['return TextGenerationOperations.fromRunner("CodexTextGeneration", runCodexJson, {\n    enforcesOutputSchema: true,\n  });',
     `return withSandboxRunner(TextGenerationOperations.fromRunner("CodexTextGeneration", runCodexJson, {
    enforcesOutputSchema: true,
  }), runCodexJson);`],
  ], helpers)

  edit('provider/Drivers/CodexManagedProvider', [
    ['    textGeneration,\n    investigatesCheckout:', '    textGeneration: inheritSandboxRunner(textGeneration, nativeGeneration),\n    investigatesCheckout:'],
  ], 'import { inheritSandboxRunner } from "../../sandboxGeneration.ts";')

  edit('provider/Drivers/AntigravityDriver', [
    ['input: AntigravityAdapterV2RuntimeInput,\n    ): Effect.fn.Return<', 'input: AntigravityAdapterV2RuntimeInput,\n      sandbox = false,\n    ): Effect.fn.Return<'],
    ['const runtime = yield* makeAntigravityAcpRuntime({', `if (sandbox) {
        const safe = yield* isAntigravityTextGenerationAvailable(profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.orElseSucceed(() => false),
        );
        if (!safe || profileMcpNames.length || !antigravityAuthUsesBrowser(auth.authMethod)) {
          return yield* new ProviderSetupError({ instanceId, operation: "start", detail: "Unsafe Antigravity subscription configuration" });
        }
      }
      const runtime = yield* makeAntigravityAcpRuntime({`],
    ['        spawn,\n        profileMcpNames,', `        spawn: sandbox ? { ...spawn, args: [...spawn.args, "--include-default-customizations=false", "--sandbox"] } : spawn,
        profileMcpNames,`],
    ['makeRuntime: (cwd) =>\n        makeRuntime({\n          cwd,\n          mcpServers: [],\n        }),',
     'makeRuntime: (cwd, sandbox) => makeRuntime({ cwd, mcpServers: [] }, sandbox),'],
  ], '')

  edit('textGeneration/AntigravityTextGeneration', [
    ['readonly makeRuntime: (\n    cwd: string,', 'readonly makeRuntime: (\n    cwd: string,\n    sandbox?: boolean,'],
    ['const { operation } = input;', 'const { operation } = input;\n      const sandbox = Object.is(input.outputSchema, SandboxReply);'],
    ['options.makeRuntime(cwd)', 'options.makeRuntime(cwd, sandbox)'],
    ['yield* applyAntigravityAcpModelSelection({', 'const actualModel = yield* applyAntigravityAcpModelSelection({'],
    ['const savedOptions = input.modelSelection.options;', `if (sandbox && actualModel !== input.modelSelection.model) {
              return yield* new TextGenerationError({ operation, detail: "Antigravity model changed" });
            }
            const savedOptions = input.modelSelection.options;`],
    ['if (\n                thinking !== undefined &&', `if (sandbox && (savedOptions.length !== 1 || !thinking || typeof selected !== "string" ||
                  !collectSessionConfigOptionValues(thinking).includes(selected))) {
                return yield* new TextGenerationError({ operation, detail: "Unavailable Antigravity thinking level" });
              }
              if (
                thinking !== undefined &&`],
    ['error.code === -32602', '!sandbox && error.code === -32602'],
    ['if (result.stopReason === "cancelled")', 'if (sandbox ? result.stopReason !== "end_turn" : result.stopReason === "cancelled")'],
    ['return yield* TextGenerationOperations.decodeJsonReply', `if (sandbox) {
          return yield* Schema.decodeEffect(Schema.fromJsonString(input.outputSchema))(rawResult, { onExcessProperty: "error" });
        }
        return yield* TextGenerationOperations.decodeJsonReply`],
    ['return TextGenerationOperations.fromRunner(\n    "AntigravityTextGeneration",', 'return withSandboxRunner(TextGenerationOperations.fromRunner(\n    "AntigravityTextGeneration",'],
    ['runAntigravityJson),\n  );','runAntigravityJson),\n  ), runAntigravityJson);'],
  ], helpers)
}
