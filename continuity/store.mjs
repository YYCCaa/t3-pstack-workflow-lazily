import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

const lifetime = 7 * 24 * 60 * 60 * 1000
const progress = { done: '', next: '', evidence: '', workers: '', steps: 0 }
const editable = new Set([
  ...Object.keys(progress),
  'branch',
  'head',
  'reason',
])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function validField(key, value) {
  if (['steps', 'generation'].includes(key))
    return Number.isSafeInteger(value) && value >= 0
  return typeof value === 'string' && value.length <= 16384 && !value.includes('\0')
}

function valid(record) {
  return (
    record &&
    typeof record.id === 'string' &&
    uuid.test(record.id) &&
    ['main', 'worker'].includes(record.kind) &&
    Number.isSafeInteger(record.createdAt) &&
    record.createdAt > 0 &&
    (record.highContext === undefined || typeof record.highContext === 'boolean') &&
    Number.isSafeInteger(record.updatedAt) &&
    record.updatedAt >= record.createdAt &&
    ['goal', 'models', 'role', 'cwd', ...Object.keys(progress)].every((key) =>
      validField(key, record[key]),
    ) &&
    [...editable, 'generation'].every(
      (key) => !Object.hasOwn(record, key) || validField(key, record[key]),
    )
  )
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

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)

// Windows refuses to replace a file while another hook reads it. Readers finish within milliseconds.
function replace(temp, path) {
  const deadline = performance.now() + 1000
  for (;;) {
    try {
      return renameSync(temp, path)
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || performance.now() >= deadline)
        throw error
      pause()
    }
  }
}

export function locked(lock, action, timeout = 5000) {
  const owner = `${process.pid}-${randomUUID()}`
  const pending = join(dirname(lock), owner)
  mkdirSync(join(pending, owner), { recursive: true, mode: 0o700 })
  const deadline = performance.now() + timeout
  try {
    for (;;) {
      try {
        renameSync(pending, lock)
        break
      } catch (error) {
        if (
          !['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) ||
          performance.now() >= deadline
        )
          throw error
        reap(lock)
        pause()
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

function readRecord(file) {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null
    const record = JSON.parse(readFileSync(file, 'utf8'))
    if (!valid(record)) return null
    delete record.sinceSave
    delete record.rotationRequested
    if (record.kind === 'worker' && record.reason !== 'handoff' && Date.now() - record.updatedAt >= lifetime) return null
    return record
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export function sameCheckout(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function within(parent, path) {
  const diff = relative(parent, path)
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep)
}

export function store(root, threadId, stopped = () => false, desktopLive = () => false) {
  if (!isAbsolute(root) || typeof threadId !== 'string' || !threadId.length) {
    throw new TypeError('Expected an absolute root and a nonempty thread ID')
  }
  const key = createHash('sha256').update(threadId, 'utf16le').digest('hex')
  const file = join(root, key + '.json')

  const read = () => readRecord(file)

  function records() {
    return readdirSync(root)
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .map((name) => readRecord(join(root, name)))
      .filter(Boolean)
  }

  function live(r) {
    if (r.kind === 'main') return true
    if (!r.parentThread || !r.parentId) return false
    if (r.plain) return desktopLive(r)
    const parent = store(root, r.parentThread).read()
    return parent?.kind === 'main' && parent.id === r.parentId &&
      (!parent.interruptedAt || r.createdAt > parent.interruptedAt)
  }

  function inUse(cwd) {
    return records().some((r) => sameCheckout(r.cwd, cwd) && live(r))
  }

  function canWrite(r) {
    return !!r && !r.readOnly && r.reason !== 'handoff' && live(r)
  }

  function save(record) {
    if (!valid(record)) throw new TypeError('Invalid continuity record')
    const temp = file + '.tmp'
    // Windows may hold a file briefly after it is written. Only recursive removal retries.
    const clear = () => rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    clear()
    try {
      writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      replace(temp, file)
      return record
    } finally {
      clear()
    }
  }

  function change(action) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    // A registration checks other threads' records and publishes its own under one lock.
    return locked(join(root, 'registry.lock'), () => action(read()))
  }

  function active(current, id) {
    if (!current || current.id !== id || current.reason === 'handoff' || !live(current))
      throw Error('Inactive task')
    return current
  }

  return {
    thread: threadId,
    read,
    live,
    canWrite,
    inUse,
    setHighContext(id, high, { branch, head }) {
      return change((current) => {
        active(current, id)
        if (!!current.highContext === high) return false
        if (head) Object.assign(current, { branch, head })
        save({ ...current, highContext: high, updatedAt: Date.now() })
        return true
      })
    },
    admit(id) {
      return change((current) => {
        active(current, id)
        return save({
          ...current,
          steps: current.steps + 1,
          updatedAt: Date.now(),
        })
      })
    },
    handoffs(parentId) {
      return records()
        .filter((r) => r.reason === 'handoff' && r.parentThread === threadId && r.parentId === parentId)
        .map(({ models, ...record }) => ({ thread: record.thread, record }))
    },
    workers(parentId) {
      return records()
        .filter((r) => r.reason !== 'handoff' && r.parentThread === threadId && r.parentId === parentId)
        .map(({ thread, id, role, cwd, readOnly, assignmentId }) => ({
          thread,
          id,
          role,
          cwd,
          readOnly,
          ...(assignmentId ? { assignmentId } : {}),
        }))
    },
    acknowledge(parentId, childThread, childId) {
      return change((parent) => {
        const child = store(root, childThread)
        const r = child.read()
        if (
          parent?.kind !== 'main' ||
          parent.id !== parentId ||
          r?.id !== childId ||
          r.parentId !== parentId ||
          r.parentThread !== threadId ||
          (r.reason !== 'handoff' && !stopped(childThread, threadId))
        )
          throw Error('No matching handoff')
        unlinkSync(child.file)
        return true
      })
    },
    file,
    begin({
      goal,
      models = '',
      kind = 'main',
      role = '',
      cwd = '',
      parentThread,
      parentId,
      assignmentId,
      readOnly = false,
      plain = false,
      startedAt,
    }) {
      return change((current) => {
        const binding = parentThread
          ? { thread: threadId, parentThread, parentId, readOnly, assignmentId, ...(plain ? { plain } : {}) }
          : {}
        if (parentThread) {
          if (!live({ kind, ...binding, createdAt: startedAt ?? Date.now() })) throw Error('Inactive parent')
          if (
            current &&
            (!!current.plain !== plain || current.parentId !== parentId ||
              current.parentThread !== parentThread ||
              !sameCheckout(current.cwd, cwd) ||
              current.role !== role ||
              (current.assignmentId && current.assignmentId !== assignmentId) ||
              current.readOnly !== readOnly ||
              current.goal !== goal ||
              current.reason === 'handoff')
          )
            throw Error('Worker assignment changed')
        }
        if (current) {
          if (current.kind !== 'main' || kind !== 'main' || current.goal === goal) return current
          if (records().some(r => r.parentId === current.id))
            throw Error('Resolve unfinished workers and handoffs before changing the goal')
        }
        const now = Date.now()
        const record = {
          id: randomUUID(),
          goal,
          models,
          kind,
          role,
          cwd,
          ...binding,
          createdAt: now,
          ...(current && { modeStartedAt: current.modeStartedAt ?? current.createdAt }),
          updatedAt: now,
          ...progress,
        }
        return save(record)
      })
    },
    pinModels(id, models, publish) {
      return change(current => {
        if (current?.id !== id || current.kind !== 'main') throw Error('Main task changed')
        if (!validField('models', models)) throw Error('Invalid or oversized model sheet')
        publish()
        if (current.models !== models) save({ ...current, models, updatedAt: Date.now() })
        return current.models
      })
    },
    patch(id, fields) {
      return change((current) => {
        if (!current || current.id !== id) return null
        if (current.reason === 'handoff' || (current.parentThread && !live(current)))
          throw Error('Worker inactive or awaiting acknowledgement')
        for (const [key, value] of Object.entries(fields)) {
          if (!editable.has(key)) continue
          if (!validField(key, value)) throw new TypeError(`Invalid ${key}`)
          current[key] = value
        }
        current.updatedAt = Date.now()
        return save(current)
      })
    },
    interrupt(id) {
      return change(current => {
        if (current?.id !== id || current.kind !== 'main') return
        const now = Date.now()
        save({ ...current, interruptedAt: now, updatedAt: now })
      })
    },
    finish(id, automatic = false) {
      return change((current) => {
        if (!current || current.id !== id) return false
        if (current.reason === 'handoff') throw Error('Parent acknowledgement required')
        if (automatic && (current.kind === 'main' || current.reason === 'parked')) return false
        unlinkSync(file)
        return true
      })
    },
  }
}
