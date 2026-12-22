async function taskControl(server, name, args, signal) {
  if (server?.type !== 'http' || !server.headers?.Authorization) throw Error('Missing T3 session')
  const version = '2026-07-28'
  const response = await fetch(server.url, {
    method: 'POST', redirect: 'error', signal,
    headers: {
      Authorization: server.headers.Authorization, Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json', 'mcp-method': 'tools/call', 'mcp-name': name,
      'mcp-protocol-version': version,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name, arguments: args, _meta: {
        'io.modelcontextprotocol/protocolVersion': version,
        'io.modelcontextprotocol/clientCapabilities': {},
        'io.modelcontextprotocol/clientInfo': { name: 't3-sandbox', version: '1' },
      },
    } }),
  })
  if (!response.ok) throw Error('T3 control failed')
  const { result } = await response.json()
  if (!result || result.isError) throw Error('T3 control failed')
  return result.structuredContent ?? result.content
}

// The T3 server and its authorization header stay inside the host's control handlers.
export function toolRegistry(z, { role, layout, sessionId, instanceId, model, call, requireProvider }, server) {
  const tools = []
  function add(name, description, shape, control) {
    const inputSchema = z.object(shape).strict()
    async function invoke(input) {
      try {
        const args = inputSchema.parse(input)
        const result = await call(sessionId, { ...args, op: name }, control && (signal => control(args, signal)))
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!result?.exitCode }
      } catch (err) {
        let text = 'Operation refused. Return to the parent.'
        if (layout && name === 'checkpoint') {
          text = JSON.stringify({ exitCode: 1, stdout: '', stderr: 'Checkpoint failed. ' + layout.checkpoint })
        } else if (/^(Unavailable tool|Unavailable transcript|Commit unavailable)$/.test(err?.message))
          text = err.message
        else if (role === 'main') {
          const hint = ['edit', 'patch', 'shell'].includes(name) ? '\n' + layout.guidance : ''
          text = JSON.stringify({ exitCode: 1, stdout: '', stderr: 'Operation failed.' + hint })
        }
        return { content: [{ type: 'text', text }], isError: true }
      }
    }
    tools.push({ name, description, inputSchema, invoke })
  }
  const path = z.string().min(1)
  const verifier = ['auditor', 'reviewer', 'tester'].includes(role)
  const hint = verifier ? ' The checkout and Git are read-only. Use artifact to create evidence.'
    : role === 'main' ? ' ' + layout.hint : ''
  add('shell', 'Run one executable with an argument list in the private checkout.' + hint, { argv: z.array(z.string()).min(1) })
  add('read', 'Read a checkout file.', { path })
  if (verifier) {
    add('artifact', 'Create a new UTF-8 file in the original project under ' + layout.artifactBase +
      ' Use a new filename of 1-96 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.' +
      ' Existing files cannot be changed. Returns the project-relative path.', { name: path, text: z.string() })
  } else {
    add('edit', 'Write a checkout file.' + hint, { path, text: z.string() })
    add('patch', 'Replace a unique literal match.' + hint, { path, before: z.string().min(1), after: z.string() })
  }
  add('digest', 'Compute a file SHA-256.', { path })
  add('checkpoint', 'Record progress at a milestone.' + (layout ? ' ' + layout.checkpoint : ''),
    { done: z.string(), next: z.string() })
  if (role === 'main') {
    add('delegate_task', 'Start a protected worktree task. Omit target to use this provider and model.', {
      task: path, role: z.enum(['implementation', 'test', 'review']), clientRequestId: path,
      model: path.optional(),
      target: z.object({ providerInstanceId: path, model: path,
        options: z.record(z.string(), z.union([z.string(), z.boolean()])).optional() }).strict().optional(),
    }, (args, signal) => {
      if (args.target && args.model) throw Error('Ambiguous model')
      const target = args.target ?? { providerInstanceId: instanceId, model: args.model ?? model }
      requireProvider(target.providerInstanceId, target.model)
      return taskControl(server, 'delegate_task', {
        task: args.task, role: args.role, clientRequestId: args.clientRequestId,
        isolation: 'worktree', mode: 'async', target,
      }, signal)
    })
    for (const name of ['task_status', 'task_cancel'])
      add(name, 'Manage one delegated task.', { taskId: path }, ({ taskId }, signal) =>
        taskControl(server, name, { taskId }, signal))
  }
  if (role === 'implementation') add('commit', 'Commit the listed paths to your worker branch.', { request: z.object({
    requestId: z.string(), expectedTip: z.string(), paths: z.array(path), message: z.string(),
  }).strict() })
  if (role === 'auditor') add('transcript', 'Read the scoped transcript for an audit.', {})
  return tools
}
