import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const mode = 'skills/poteto-mode/'
const shared = mode + 'SKILL.md'
const dispatch = mode + 'dispatch.md'
const worker = mode + 'worker.md'
const persona = 'agents/poteto-agent.md'
const callers = [
  ...[
    'arena',
    'automate-me',
    'figure-it-out',
    'no-comments',
    'poteto-help',
    'recall',
    'show-me-your-work',
    'swarm',
  ].map((name) => `skills/${name}/SKILL.md`),
  ...[
    'autonomous-run',
    'bug-fix',
    'eval',
    'feature',
    'hillclimb',
    'perf-issue',
    'refactoring',
    'runtime-forensics',
    'session-pickup',
    'trace-forensics',
    'worktree-cleanup',
  ].map((name) => mode + 'playbooks/' + name + '.md'),
]
export const dispatchFiles = [shared, dispatch, worker, persona, ...callers]

function updateLinks(file, source) {
  const path = file.startsWith(mode) ? '../dispatch.md' : '../poteto-mode/dispatch.md'
  const result = source
    .replace(/Every worker runs on this machine, so a worker that writes gets .*?, per/, 'Registration creates a home for each worker, per')
    .replace(/and `isolation: "worktree"` that starts from fresh trunk/, 'and no isolation option')
    .replace(/A file-writing delegate works in your checkout .*?from `HEAD`,/, 'A file-writing delegate works in its registered home,')
    .replaceAll(/\.\.\/SKILL\.md#(models|subagents)/g, path + '#$1')
    .replaceAll(
      /Subagents section(?: of the \*\*poteto-mode\*\* skill)?/g,
      `[Subagents](${path}#subagents) section`,
    )
    .replaceAll("poteto-mode's Dispatch on T3", `[Dispatch on T3](${path}#dispatch-on-t3)`)
  assert.notEqual(result, source, 'Missing dispatch reference in ' + file)
  return result
    .replace(/Commit and open a PR\..*/, 'Commit and follow [Landing](../poteto-mode/playbooks/landing.md).')
    .replace(/^- "babysit this pr".*\n- "land the stack".*$/m, '- For local review status and landing a stack, follow [Landing](../poteto-mode/playbooks/landing.md).')
}

export function prepareDispatch(dir) {
  const read = (file) => readFileSync(join(dir, file), 'utf8')
  const write = (file, value) => writeFileSync(join(dir, file), value)
  const template = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').trimEnd()
  const original = read(shared)
  const subagents = original.indexOf('## Subagents\n')
  const reply = original.indexOf('## Writing the reply\n')
  const models = original.indexOf('## Models\n')
  assert(subagents > 0 && subagents < reply && reply < models, 'Unexpected poteto-mode sections')

  const setup = /^Before selecting any worker or panel,.*\n\nBundled skills live at .*$/m
  const kickoff =
    /^- Starting any agent with `delegate_task` → the first line of its kickoff is (.*absolute path of this skill's folder\.).*\n/m
  assert.match(original, setup)
  assert.match(original, kickoff)
  const common = (original.slice(0, subagents) + original.slice(reply, models))
    .replace('Apply this routing only to the requested task and its follow-ups.',
      'In the main chat, follow the current request under these rules until the user ends Poteto mode with the off command.')
    .replace(setup, () => template('routing.md'))
    .replace(kickoff, '')
    .replace(
      'Open each subagent brief, PR `## Why`, and final report',
      'Open each final report',
    )
  write(shared, common.trimEnd() + '\n')

  const brief = 'After `begin`, run `source`, infer the branch and ask with the question tool. Wait for confirmation, then run `source BRANCH`. ' +
    'Start each desktop brief with the standalone worker command from Task continuity. ' +
    'Tell the worker to use the returned home and read `<plugin root>/skills/poteto-mode/worker.md` in its own host plugin.'
  const rules = original
    .slice(subagents, reply)
    .replace('**Dispatch on T3.** ', () => '### Dispatch on T3\n\n' + brief + '\n\n')
    .replace('the worker.md pointer still comes first', 'registration comes first, then the worker.md pointer')
    .replace(/Send a follow-up to an existing child .*?a process it still runs\./, 'Send a message to a child only while it is still running. Once its turn ends, its registration ends too, and every tool call it makes fails. Its checkout and branch stay for the replacement.')
    .replaceAll("this file's absolute path", 'the absolute path to `skills/poteto-mode/SKILL.md`')
  assert.match(rules, /only while it is still running/)
  write(dispatch, template('main.md') + '\n\n' + rules + original.slice(models))

  const leaf = read(worker).replace(
    /^- If you start an agent,.*$/m,
    '- Skip `dispatch.md` unless your kickoff names agents you may start. Read it before starting any of them.',
  )
  write(worker, leaf.replace(/^- Open every PR[\s\S]*$/m, '') + '\n' + template('worker.md') + '\n')
  const agent = read(persona)
    .replace(/ Spawn a fresh `poteto-agent`.*? section names\./, '')
    .replace(
      'Use the absolute path your parent gave you.',
      'Use the absolute path your parent gave you. Skip `dispatch.md` unless the brief explicitly names agents you may start.',
    )
  write(persona, agent)
  for (const file of callers) write(file, updateLinks(file, read(file)))
}
