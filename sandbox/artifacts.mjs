import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pinDirectory } from './handles.mjs'
import { createArtifactExclusive } from './mxc.mjs'
import { checkedRoot } from './worktree.mjs'

const device = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i

export function artifactBase({ role: assignedRole, id, goal, createdAt }) {
  const role = assignedRole === 'reviewer' ? 'auditor' : assignedRole
  if (!['auditor', 'tester'].includes(role) || !Number.isSafeInteger(createdAt) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw Error('Invalid verifier registration')
  const slug = goal.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '')
  const summary = !slug || device.test(slug) ? 'verification' : slug
  const timestamp = new Date(createdAt).toISOString().replaceAll(':', '-')
  return [role, id, summary, timestamp].join('/') + '/'
}

export function reserveArtifacts(project, base) {
  return open(project, base, false)
}

export function openDesktopArtifacts(project, verifiedRecord) {
  return open(checkedRoot(project), artifactBase(verifiedRecord), true)
}

function open(project, base, reopen) {
  const parts = base.split('/')
  if (parts.pop() !== '' || parts.length !== 4 || parts.some(name => !/^[a-z0-9][a-z0-9.-]*$/i.test(name)))
    throw Error('Invalid artifact directory')
  const locks = []
  const release = () => { while (locks.length) locks.pop()() }
  let directory = project
  try {
    locks.push(pinDirectory(project, { projectRoot: true }))
    for (const [index, name] of parts.entries()) {
      directory = join(directory, name)
      try { mkdirSync(directory) } catch (err) {
        if ((!reopen && index !== 0) || err.code !== 'EEXIST') throw err
      }
      locks.push(pinDirectory(directory))
    }
  } catch (error) {
    release()
    throw error
  }
  return {
    release,
    async add({ name, text }, signal) {
      if (!locks.length) throw Error('Closed artifact directory')
      if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(name) ||
          name.endsWith('.') || device.test(name) || typeof text !== 'string' || !text.isWellFormed())
        throw Error('Invalid artifact')
      await createArtifactExclusive(directory, name, text, signal)
      return { path: base + name }
    },
  }
}
