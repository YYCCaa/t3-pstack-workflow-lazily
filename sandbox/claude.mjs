import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

export async function claudeProvider(t3Server, { fixture = false } = {}) {
  const resolve = createRequire(join(t3Server, 'package.json')).resolve
  const sdk = await import(pathToFileURL(resolve('@anthropic-ai/claude-agent-sdk')))
  const { z } = await import(pathToFileURL(resolve('zod')))
  return ({ role, layout, model }) => {
    const main = role === 'main'
    let nativeId
    return (options, registry) => {
      const { sessionId, resume, resumeSessionAt, forkSession } = options
      if (main && (forkSession || resumeSessionAt !== undefined ||
          (resume !== undefined && (!nativeId || resume !== nativeId || sessionId !== undefined)) ||
          (nativeId && sessionId !== undefined && sessionId !== nativeId)))
        throw Error('Protected main cannot resume a foreign or forked session')
      const result = configure(main, layout, model, options, registry)
      if (main) nativeId ??= sessionId
      return result
    }
  }
  function configure(main, layout, model, options, registry) {
    if (options.model !== undefined && options.model !== model && options.model !== model + '[1m]')
      throw Error('Claude model changed')
    const tools = registry(z).map(({ name, description, inputSchema, invoke }) =>
      sdk.tool(name, description, inputSchema.shape, invoke))
    const allowedTools = tools.map(t => 'mcp__sandbox__' + t.name)
    return {
      model: options.model ?? model, effort: options.effort, thinking: options.thinking, cwd: options.cwd,
      env: Object.fromEntries(Object.entries(options.env ?? {}).filter(([name]) =>
        !/^(OPENAI_API_KEY|GEMINI_API_KEY)$/i.test(name) &&
        (fixture || !/^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|DEFAULT_.*_MODEL)|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY))$/i.test(name)))),
      pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable,
      sessionId: options.sessionId, resume: options.resume,
      includePartialMessages: true, tools: [], allowedTools,
      permissionMode: 'dontAsk', canUseTool: async () => ({ behavior: 'deny', message: 'Sandbox only' }),
      settingSources: [], plugins: [], strictMcpConfig: true,
      settings: {
        disableAllHooks: true, autoMemoryEnabled: false,
        ...Object.fromEntries(['fastMode', 'ultracode', 'alwaysThinkingEnabled']
          .filter(key => typeof options.settings?.[key] === 'boolean')
          .map(key => [key, options.settings[key]])),
      },
      systemPrompt: main
        ? 'Use only sandbox tools. Save progress with checkpoint at milestones.\n' + layout.guidance
        : 'Use only the sandbox tools. Save progress with checkpoint at milestones. Refer blocked operations to your parent.',
      mcpServers: { sandbox: sdk.createSdkMcpServer({ name: 'sandbox', tools }) },
    }
  }
}
