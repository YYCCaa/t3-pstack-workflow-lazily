import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

const lifetime = 7 * 24 * 60 * 60 * 1000
const progress = { done: '', next: '', evidence: '', workers: '', steps: 0 }
const editable = new Set([...Object.keys(progress), 'branch', 'head', 'reason', 'rotationRequested'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function validField(key, value) {
  if (key === 'steps') return Number.isSafeInteger(value) && value >= 0
  if (key === 'rotationRequested') return typeof value === 'boolean'
  return typeof value === 'string' && value.length <= 16384 && !value.includes('\0')
}

function valid(record) {
  return record && typeof record.id === 'string' && uuid.test(record.id)
    && ['main', 'worker'].includes(record.kind)
    && Number.isSafeInteger(record.createdAt) && record.createdAt > 0
    && Number.isSafeInteger(record.updatedAt) && record.updatedAt >= record.createdAt
    && ['goal', 'models', 'role', 'cwd', ...Object.keys(progress)].every(key => validField(key, record[key]))
    && [...editable].every(key => !Object.hasOwn(record, key) || validField(key, record[key]))
}

// Publish the owner and lock together. A delayed reaper can only remove
// the exact owner's marker, never the contents of a replacement lock.
function reap(lock) {
  try {
    const [owner] = readdirSync(lock)
    if (owner) {
      const pid = Number(owner.split('-')[0])
      try {
        process.kill(pid, 0)
        return
      } catch (error) {
        if (error.code !== 'ESRCH') return
      }
      rmdirSync(join(lock, owner))
    }
    rmdirSync(lock)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  }
}

function locked(lock, action) {
  const owner = `${process.pid}-${randomUUID()}`
  const pending = join(dirname(lock), owner)
  mkdirSync(join(pending, owner), { recursive: true, mode: 0o700 })
  const deadline = performance.now() + 5000
  try {
    for (;;) {
      try {
        renameSync(pending, lock)
        break
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)
          || performance.now() >= deadline) throw error
        reap(lock)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      }
    }
    try {
      return action()
    } finally {
      renameSync(lock, pending)
    }
  } finally {
    rmSync(pending, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function store(root, threadId) {
  if (!isAbsolute(root) || typeof threadId !== 'string' || !threadId.length) {
    throw new TypeError('Expected an absolute root and a nonempty thread ID')
  }
  const key = createHash('sha256').update(threadId, 'utf16le').digest('hex')
  const file = join(root, key + '.json')

  function read() {
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null
      const record = JSON.parse(readFileSync(file, 'utf8'))
      if (!valid(record) || Date.now() - record.updatedAt >= lifetime) return null
      return record
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }

  function save(record) {
    if (!valid(record)) throw new TypeError('Invalid continuity record')
    const temp = file + '.tmp'
    rmSync(temp, { force: true })
    try {
      writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      renameSync(temp, file)
      return record
    } finally {
      rmSync(temp, { force: true })
    }
  }

  function change(action) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    return locked(file + '.lock', () => action(read()))
  }

  return {
    read,
    begin({ goal, models = '', kind = 'main', role = '', cwd = '' }) {
      return change(current => {
        if (current) return current
        const now = Date.now()
        return save({
          id: randomUUID(), goal, models, kind, role, cwd,
          createdAt: now, updatedAt: now, ...progress,
        })
      })
    },
    patch(id, fields) {
      return change(current => {
        if (!current || current.id !== id) return null
        for (const [key, value] of Object.entries(fields)) {
          if (!editable.has(key)) continue
          if (!validField(key, value)) throw new TypeError(`Invalid ${key}`)
          current[key] = value
        }
        current.updatedAt = Date.now()
        return save(current)
      })
    },
    finish(id) {
      return change(current => {
        if (!current || current.id !== id) return false
        unlinkSync(file)
        return true
      })
    },
  }
}
