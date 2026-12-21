import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { sameCheckout } from '../continuity/store.mjs'
import { checkpointFile } from './mxc.mjs'
import { checkedRoot, git, verifyFiles } from './worktree.mjs'

export function auditDirectory(project, empty, layout) {
  const directory = join(project, layout.base.slice(0, -1))
  const host = (...args) => git(project, empty, ...args)
  function validate() {
    verifyFiles(directory)
    if (!sameCheckout(realpathSync.native(host('rev-parse', '--show-toplevel')), project) ||
        !sameCheckout(realpathSync.native(host('rev-parse', '--absolute-git-dir')), join(project, '.git')) ||
        host('ls-files', '--', layout.base) || host('check-ignore', '--', layout.base) !== layout.base)
      throw Error('Expected an ignored audit directory in the active repository')
  }
  checkedRoot(project)
  for (const path of [join(project, '.audit'), join(project, '.audit/poteto'), directory]) {
    try { mkdirSync(path) } catch (e) { if (e.code !== 'EEXIST') throw e }
    checkedRoot(path)
  }
  return { directory, validate }
}

export async function saveCheckpoint(a, directory, signal, record, request) {
  const { done, next } = request
  const evidence = record.kind === 'main' && request.evidence !== undefined ? request.evidence : record.evidence
  if (![done, next, evidence].every(v => typeof v === 'string' && v.length <= 16384 && !v.includes('\0')) ||
      !done.trim() || !next.trim() ||
      (record.done === done && record.next === next && record.evidence === evidence))
    throw Error('Invalid checkpoint')
  const data = {
    recordId: record.id, parentId: record.parentId, role: a.role, done, next,
    ...(record.kind === 'main' && request.evidence !== undefined ? { evidence } : {}),
    updatedAt: Date.now(),
  }
  await checkpointFile(a, directory, signal, JSON.stringify(data, null, 2) + '\n')
}
