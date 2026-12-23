import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { sameCheckout } from '../continuity/store.mjs'
import { checkpointFile } from './mxc.mjs'
import { checkedRoot, git, verifyFiles } from './worktree.mjs'

export function auditDirectory(project, empty, layout) {
  const directory = join(project, layout.base.slice(0, -1))
  const host = (...args) => git(project, empty, ...args)
  const gitDir = join(project, '.git')
  const info = join(gitDir, 'info')
  const exclude = join(info, 'exclude')
  function ignored() {
    try {
      host('check-ignore', '--quiet', '--', layout.base)
      return true
    } catch (error) {
      if (error.status === 1) return false
      throw Error('Cannot check Git ignore rules in ' + project + '. Check repository permissions.', { cause: error })
    }
  }
  function checkRepository() {
    if (!sameCheckout(realpathSync.native(host('rev-parse', '--show-toplevel')), project) ||
        !sameCheckout(realpathSync.native(host('rev-parse', '--absolute-git-dir')), gitDir))
      throw Error('Expected the active repository at ' + project)
  }
  function validate() {
    verifyFiles(directory)
    checkRepository()
    if (host('ls-files', '--', '.audit/poteto/'))
      throw Error(project + ' has tracked audit files. Remove .audit/poteto/ from the Git index.')
    if (!ignored())
      throw Error(project + ' does not ignore /.audit/poteto/. Remove conflicting rules from .gitignore.')
  }
  checkedRoot(project)
  checkedRoot(gitDir)
  checkRepository()
  for (const path of [join(project, '.audit'), join(project, '.audit/poteto'), directory]) {
    try { mkdirSync(path) } catch (e) { if (e.code !== 'EEXIST') throw e }
    checkedRoot(path)
  }
  try {
    if (lstatSync(info, { throwIfNoEntry: false })) checkedRoot(info)
    const entry = lstatSync(exclude, { throwIfNoEntry: false })
    if (entry && (!entry.isFile() || entry.nlink !== 1 || !sameCheckout(realpathSync.native(exclude), exclude)))
      throw Error('Redirected path or hard link in sandbox')
    if (!ignored()) {
      mkdirSync(info, { recursive: true })
      checkedRoot(info)
      appendExclusion(exclude, entry)
    }
  } catch (error) {
    throw Error('Cannot ignore /.audit/poteto/ in ' + project + '. Check .git/info/exclude and its permissions. ' +
      error.message, { cause: error })
  }
  return { directory, validate }
}

function appendExclusion(path, exists) {
  let fd
  try {
    fd = openSync(path, exists ? 'a+' : 'ax+')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    verifyFiles(path)
    fd = openSync(path, 'a+')
  }
  try {
    const file = fstatSync(fd, { bigint: true })
    const entry = lstatSync(path, { bigint: true })
    if (!file.isFile() || file.nlink !== 1n || file.dev !== entry.dev || file.ino !== entry.ino ||
        !sameCheckout(realpathSync.native(path), path)) throw Error('Redirected or hard-linked exclude file')
    const last = Buffer.alloc(1)
    if (file.size) readSync(fd, last, 0, 1, file.size - 1n)
    const prefix = file.size && last[0] !== 10 ? '\n' : ''
    writeSync(fd, prefix + '/.audit/poteto/\n')
  } finally {
    closeSync(fd)
  }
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
