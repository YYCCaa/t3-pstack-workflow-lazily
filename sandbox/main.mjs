import { mkdirSync, mkdtempSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { store, within, sameCheckout } from '../continuity/store.mjs'
import { checkedRoot, verifyFiles } from './worktree.mjs'
import { auditDirectory, saveCheckpoint } from './checkpoint.mjs'
import { tool, verifyContainment } from './tools.mjs'
import { mainAudit } from './audit.mjs'

function prepare(root, registry, { cwd, id }) {
  checkedRoot(cwd)
  for (const privateRoot of [root, registry]) {
    checkedRoot(privateRoot)
    if (within(cwd, privateRoot) || within(privateRoot, cwd)) throw Error('Overlapping private root')
  }
  const gitDir = checkedRoot(join(cwd, '.git'))
  if (within(cwd, process.execPath)) throw Error('Use a runtime outside the project')
  const directory = mkdtempSync(join(root, 'main-'))
  const empty = join(directory, 'empty')
  const scratch = join(directory, 'runtime')
  mkdirSync(empty)
  mkdirSync(scratch)
  const layout = mainAudit(id)
  const { directory: audit, validate: validateAudit } = auditDirectory(cwd, empty, layout)
  const a = { role: 'main', cwd, gitDir, commonDir: gitDir, directory, empty, scratch, audit, layout }
  function validate() {
    for (const path of [cwd, gitDir, scratch, audit]) {
      if (!sameCheckout(realpathSync.native(path), path)) throw Error('Redirected sandbox root')
    }
    validateAudit()
    verifyFiles(scratch)
  }
  validate()
  for (const path of Object.values(layout.paths)) {
    const file = join(cwd, path)
    if (path.endsWith('/')) {
      mkdirSync(file, { recursive: true })
      continue
    }
    try { writeFileSync(file, '', { flag: 'wx' }) } catch (e) {
      if (e.code !== 'EEXIST' || !lstatSync(file).isFile()) throw e
    }
  }
  return { a, validate }
}

export async function mainSession(config, thread, record, signal) {
  const owner = store(config.registry, thread)
  function bind() {
    signal.throwIfAborted()
    const r = owner.read()
    if (config.enabled() !== true || r?.kind !== 'main' || r.id !== record.id ||
        ![undefined, 'save', 'resuming'].includes(r.reason) ||
        r.cwd !== record.cwd || !owner.canWrite(r) || config.authorizeMain(thread, r.id) !== true)
      throw Error('Inactive main binding')
    return r
  }
  bind()
  const { a, validate } = prepare(config.root, config.registry, record)
  await verifyContainment(a, signal)
  bind()
  let busy = false
  async function call(request, control) {
    const r = bind()
    if (busy) throw Error('Main busy')
    busy = true
    try {
      if (request.op === 'checkpoint') {
        const { done, next, evidence } = request
        validate()
        await saveCheckpoint(a, a.audit, signal, r, { done, next, evidence })
        bind()
        owner.admit(r.id, { write: true })
        const progress = { done, next }
        if (evidence !== undefined) progress.evidence = evidence
        return owner.patch(r.id, progress).steps
      }
      owner.admit(r.id, { write: true })
      validate()
      bind()
      const result = control ? await control(signal) : await tool(a, structuredClone(request), signal)
      bind()
      return result
    } finally { busy = false }
  }
  return { cwd: a.cwd, audit: a.audit, layout: a.layout, signal, bind, call }
}
