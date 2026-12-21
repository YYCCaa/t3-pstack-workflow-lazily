const destinations = {
  plan: ['plan.md', 'phases, progress tracker and fallback todos'],
  decisions: ['decisions.tsv', 'append-only decision trail'],
  resume: ['resume.md', 'session pickup'],
  evidence: ['evidence/', 'captures, traces and verification results'],
  scratch: ['scratch/', 'disposable probes and drafts'],
}

export function checkpointLayout(id) {
  const base = '.audit/poteto/' + id + '/'
  const file = base + 'checkpoint.json'
  const checkpoint = 'Call checkpoint yourself with fresh, nonempty done and next fields. ' +
    'It saves to ' + file + ' in the project. Use read with that path to check it. ' +
    'Never delegate this save or edit the registry.'
  return { base, file, checkpoint }
}

export function mainAudit(id) {
  const layout = checkpointLayout(id)
  const { base, checkpoint } = layout
  const paths = {}
  const hint = 'Write only for orchestration under ' + base + ' using checkout-relative paths.'
  const guide = [
    'You are the orchestrator. ' + hint,
    checkpoint,
    'Keep Git read-only. Never fall back to a temporary directory.',
    'Delegate production edits and other file writes outside the active record to subagents with delegate_task.',
  ]
  for (const [key, [name, purpose]] of Object.entries(destinations)) {
    paths[key] = base + name
    guide.push(paths[key] + ' for ' + purpose)
  }
  return { ...layout, paths, hint, guidance: guide.join('\n') }
}
