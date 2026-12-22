import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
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
    if (record.reason !== 'handoff' && Date.now() - record.updatedAt >= lifetime) return null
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

const overlaps = (a, b) => within(a, b) || within(b, a)

function sandboxBinding(assignment, thread) {
  const { parentThread, parentId, assignmentId, role, goal, cwd, generation, policyVersion } =
    assignment ?? {}
  if (
    ![thread, parentThread, parentId, assignmentId, goal, cwd, policyVersion].every(
      (value) => validField('text', value) && value.trim(),
    ) ||
    thread === parentThread ||
    !uuid.test(parentId) ||
    !['implementation', 'tester', 'auditor'].includes(role) ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    !isAbsolute(cwd) ||
    !statSync(cwd, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync.native(cwd) !== cwd
  )
    throw new TypeError('Invalid sandbox assignment')
  return { thread, parentThread, parentId, assignmentId, role, goal, cwd, generation }
}

export function store(root, threadId, stopped = () => false, desktopLive = () => false) {
  if (!isAbsolute(root) || typeof threadId !== 'string' || !threadId.length) {
    throw new TypeError('Expected an absolute root and a nonempty thread ID')
  }
  const key = createHash('sha256').update(threadId, 'utf16le').digest('hex')
  const file = join(root, key + '.json')

  const read = () => readRecord(file)

  const leaseFile = (cwd) =>
    join(
      root,
      createHash('sha256')
        .update(process.platform === 'win32' ? cwd.toLowerCase() : cwd)
        .digest('hex') + '.lease',
    )

  function readLease(path) {
    let lease
    try {
      lease = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      if (!(error instanceof SyntaxError)) throw error
    }
    if (
      !Number.isSafeInteger(lease?.generation) ||
      lease.generation < 1 ||
      lease.access !== 'write' ||
      ![lease.cwd, lease.thread, lease.id].every((value) => typeof value === 'string' && value)
    )
      throw Error('Damaged checkout lease ' + path)
    return lease
  }

  function records() {
    return readdirSync(root)
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .map((name) => readRecord(join(root, name)))
      .filter(Boolean)
  }

  function children(parentId) {
    return records().filter((r) => r.parentThread === threadId && r.parentId === parentId)
  }

  function live(r, seen = new Set()) {
    if (r.kind === 'main') return true
    if (!r.parentThread || !r.parentId || seen.has(r.parentThread)) return false
    if (r.plain) return desktopLive(r)
    seen.add(r.parentThread)
    const parent = store(root, r.parentThread).read()
    return parent?.id === r.parentId && (parent.kind === 'main' ||
      (!!r.sandbox && parent.sandbox?.status === 'active' && parent.sandbox.canDelegate && live(parent, seen)))
  }

  function holder(cwd) {
    const lease = readLease(leaseFile(cwd))
    if (lease) return lease
    const worker = records().find(
      (r) => r.kind === 'worker' && !r.readOnly && sameCheckout(r.cwd, cwd) && live(r),
    )
    if (!worker || (worker.generation === undefined && !worker.assignmentId)) return worker
    return { ...worker, missingLease: true }
  }

  function ownedBy(lease, record, thread) {
    return (
      !!record &&
      !lease.missingLease &&
      lease.thread === thread &&
      (!record.thread || record.thread === thread) &&
      lease.id === record.id &&
      lease.generation === record.generation &&
      lease.parentThread === record.parentThread &&
      lease.parentId === record.parentId &&
      sameCheckout(lease.cwd, record.cwd)
    )
  }

  function inUse(cwd) {
    return records().some((r) => sameCheckout(r.cwd, cwd) && live(r))
  }

  function canWrite(r) {
    if (!r || r.sandbox || r.readOnly || !live(r) || r.reason === 'handoff') return false
    const lease = holder(r.cwd)
    return lease ? ownedBy(lease, r, threadId) : r.kind === 'main' && r.generation === undefined
  }

  function claimLocked(r) {
    const prior = holder(r.cwd)
    if (r.sandbox && prior && !sameCheckout(prior.cwd, r.cwd))
      throw Error('Checkout lease path mismatch')
    if (r.sandbox && r.generation !== (prior?.generation ?? 0) + 1)
      throw Error('Unexpected checkout generation')
    if (prior?.missingLease) throw Error('Missing checkout lease. Return to the parent')
    if (prior && ownedBy(prior, r, threadId)) return
    if (prior) {
      const held = store(root, prior.thread).read()
      const lending =
        prior.thread === r.parentThread &&
        prior.id === r.parentId &&
        held?.kind === 'main' &&
        ownedBy(prior, held, r.parentThread)
      const restarting =
        r.kind === 'main' &&
        !r.generation &&
        !prior.parentId &&
        prior.thread === threadId &&
        prior.id !== r.id &&
        sameCheckout(prior.cwd, r.cwd)
      if (!lending && !restarting) {
        if (held?.id === prior.id && live(held)) {
          if (held.parentId !== (r.parentId ?? r.id)) throw Error('Checkout already has a writer')
          if (held.reason === 'handoff') throw Error('Checkout is leased. Acknowledge its handoff first')
        }
        assertStopped(prior)
      }
    }
    r.generation = (prior?.generation ?? 0) + 1
    publish(leaseFile(r.cwd), {
      cwd: r.cwd,
      generation: r.generation,
      thread: threadId,
      id: r.id,
      access: 'write',
      ...(r.sandbox ? { assignmentId: r.assignmentId, registering: r } : {}),
      ...(r.parentId ? { parentThread: r.parentThread, parentId: r.parentId } : {}),
      claimedAt: Date.now(),
    })
  }

  function assertStopped(lease) {
    if (!stopped(lease.thread, lease.parentThread))
      throw Error(
        `Checkout already has a writer. It is leased to thread ${lease.thread}, generation ` +
          `${lease.generation ?? 0}. T3 does not prove that this thread and its descendants stopped`,
      )
  }

  function leases() {
    return readdirSync(root)
      .filter((name) => name.endsWith('.lease'))
      .map((name) => readLease(join(root, name)))
  }

  function assertFree(path) {
    const lease = leases()
      .filter((entry) => within(entry.cwd, path))
      .sort((a, b) => b.cwd.length - a.cwd.length)[0]
    if (lease && lease.thread !== threadId) assertStopped(lease)
  }

  function save(record) {
    if (!valid(record)) throw new TypeError('Invalid continuity record')
    return publish(file, record)
  }

  function publish(path, value) {
    const temp = path + '.tmp'
    // Windows may hold a file briefly after it is written. Only recursive removal retries.
    const clear = () => rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    clear()
    try {
      writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
      replace(temp, path)
      return value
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
    if (current?.sandbox) throw Error('Sandbox admission pending')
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
    assertFree,
    registerSandbox(assignment) {
      return change((current) => {
        const binding = sandboxBinding(assignment, threadId)
        const { parentThread, parentId, assignmentId, cwd } = binding
        const parent = store(root, parentThread)
        const main = parent.read()
        if (
          !main ||
          main.id !== parentId ||
          !isAbsolute(main.cwd) ||
          !(main.kind === 'main' ? parent.canWrite(main) :
            main.sandbox?.status === 'active' && main.sandbox.canDelegate && live(main))
        )
          throw Error('Inactive parent')
        if (overlaps(realpathSync.native(root), cwd)) throw Error('Sandbox overlaps registry')
        const existing = readLease(leaseFile(cwd))
        if (!current && existing?.assignmentId === assignmentId && existing.thread === threadId &&
          existing.registering && valid(existing.registering)) current = existing.registering
        for (const r of records()) {
          if (current && r.id === current.id) continue
          if (r.assignmentId === assignmentId) throw Error('Worker assignment already registered')
          if (r.cwd && overlaps(r.cwd, cwd) && live(r)) throw Error('Sandbox overlaps checkout')
        }
        for (const lease of leases()) {
          if (lease.assignmentId === assignmentId && lease.id !== current?.id)
            throw Error('Worker assignment already leased')
          if (!sameCheckout(lease.cwd, cwd) && overlaps(lease.cwd, cwd)) assertStopped(lease)
        }
        const { policyVersion } = assignment
        if (current) {
          const lease = readLease(leaseFile(cwd))
          if (
            current.kind !== 'worker' ||
            current.readOnly !== false ||
            current.reason === 'handoff' ||
            current.sandbox?.status !== 'pending' ||
            current.sandbox.policyVersion !== policyVersion ||
            !!current.sandbox.canDelegate !== (assignment.canDelegate === true) ||
            Object.entries(binding).some(([key, value]) => current[key] !== value) ||
            lease?.assignmentId !== assignmentId ||
            !ownedBy(lease, current, threadId)
          )
            throw Error('Sandbox assignment or ownership changed')
          if (lease.registering) {
            save(current)
            delete lease.registering
            publish(leaseFile(cwd), lease)
          }
          return current
        }
        const now = Date.now()
        const record = {
          ...binding,
          id: randomUUID(),
          kind: 'worker',
          models: main.models,
          readOnly: false,
          sandbox: { status: 'pending', policyVersion, ...(assignment.canDelegate === true ? { canDelegate: true } : {}) },
          createdAt: now,
          updatedAt: now,
          ...progress,
        }
        claimLocked(record)
        save(record)
        const lease = readLease(leaseFile(cwd))
        delete lease.registering
        publish(leaseFile(cwd), lease)
        return record
      })
    },
    sandboxCall(binding, operation, progress) {
      return change((r) => {
        const lease = r && readLease(leaseFile(r.cwd))
        if (!r?.sandbox || !live(r) || r.id !== binding.recordId ||
          r.assignmentId !== binding.assignmentId || r.generation !== binding.generation ||
          r.sandbox.policyVersion !== binding.policyVersion || r.reason === 'handoff' ||
          lease?.assignmentId !== r.assignmentId || !ownedBy(lease, r, threadId))
          throw Error('Stale sandbox ownership')
        if (operation === 'activate') {
          if (r.sandbox.status !== 'pending') throw Error('Sandbox already bound')
          r.sandbox.status = 'active'
        } else {
          if (r.sandbox.status !== 'active') throw Error('Sandbox admission pending')
          if (operation === 'verify') return r
          if (operation === 'checkpoint') {
            const { done, next } = progress
            if (![done, next].every(v => validField('text', v) && v.trim()) ||
              (done === r.done && next === r.next)) throw Error('Expected fresh progress')
            Object.assign(r, { done, next })
          } else if (operation === 'tool') {
            r.steps++
          } else throw Error('Unknown sandbox operation')
        }
        return save({ ...r, updatedAt: Date.now() })
      })
    },
    claim(id) {
      return change((current) => {
        active(current, id)
        if (canWrite(current) && (current.kind === 'worker' || current.generation)) return current
        if (current.kind === 'worker')
          throw Error('Stale checkout generation. Another writer took over. Return to the parent')
        claimLocked(current)
        return save(current)
      })
    },
    setHighContext(id, high, { branch, head }) {
      return change((current) => {
        active(current, id)
        if (!!current.highContext === high) return false
        if (head) Object.assign(current, { branch, head })
        save({ ...current, highContext: high, updatedAt: Date.now() })
        return true
      })
    },
    admit(id, { write = false } = {}) {
      return change((current) => {
        active(current, id)
        if (write && !canWrite(current)) throw Error('Checkout ownership changed')
        return save({
          ...current,
          steps: current.steps + 1,
          updatedAt: Date.now(),
        })
      })
    },
    updateGate(id, update) {
      return change((current) => {
        active(current, id)
        const gate = update(current.gate ?? {}, current)
        if (JSON.stringify(gate).length > 131072) throw Error('Too many pending verification records')
        save({ ...current, gate })
      })
    },
    updateRuns(id, update) {
      return change(current => {
        active(current, id)
        if (current.kind !== 'worker' || !current.readOnly || current.plain) throw Error('Verifier required')
        const parent = store(root, current.parentThread)
        const owner = parent.read()
        const runs = update(current.runs, owner.gate?.targets ?? {})
        if (!runs) return
        if (JSON.stringify(runs).length > 131072) throw Error('Too many verification runs')
        // Revoke the snapshot before publishing a rerun, under the same lock as attest.
        if (owner.gate.receipts?.[runs.key]?.verifier === id) {
          delete owner.gate.receipts[runs.key]
          delete owner.gate.pending
          publish(parent.file, owner)
        }
        save({ ...current, runs })
        return runs
      })
    },
    handoffs(parentId) {
      return children(parentId)
        .filter((r) => r.reason === 'handoff')
        .map(({ models, ...record }) => ({ thread: record.thread, record }))
    },
    workers(parentId) {
      return children(parentId)
        .filter((r) => r.reason !== 'handoff')
        .map(({ thread, id, role, cwd, readOnly, generation, assignmentId, sandbox }) => ({
          thread,
          id,
          role,
          cwd,
          readOnly,
          generation,
          ...(assignmentId ? { assignmentId } : {}),
          ...(sandbox ? { sandbox } : {}),
        }))
    },
    acknowledge(parentId, childId) {
      return change((parent) => {
        if (parent?.kind !== 'main' || parent.id !== parentId) throw Error('No matching handoff')
        const childThread = children(parentId).find((r) => r.id === childId)?.thread
        if (!childThread) throw Error('No matching handoff')
        const child = store(root, childThread)
        const r = child.read()
        if (
          r?.thread !== childThread ||
          r.id !== childId ||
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
    }) {
      return change((current) => {
        if (current?.sandbox) throw Error('Sandbox admission pending')
        if (
          !current &&
          records().some(
            (r) =>
              r.sandbox && live(r) && (r.assignmentId === assignmentId || (cwd && overlaps(r.cwd, cwd))),
          )
        )
          throw Error('Reserved sandbox assignment or checkout')
        const binding = parentThread
          ? { thread: threadId, parentThread, parentId, readOnly, assignmentId, ...(plain ? { plain } : {}) }
          : {}
        if (parentThread) {
          if (!live({ kind, ...binding })) throw Error('Inactive parent')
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
          if (current && !readOnly && !canWrite(current)) throw Error('Stale checkout generation')
        }
        if (current) return current
        if (cwd && (kind === 'main' || parentThread) && !readOnly) {
          const other = records().find(
            (r) => r.kind === 'main' && r.id !== parentId && sameCheckout(r.cwd, cwd),
          )
          if (other) throw Error('Checkout already has a writer')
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
          updatedAt: now,
          ...progress,
        }
        if (parentThread && readOnly) record.generation = holder(cwd)?.generation ?? 0
        else if (parentThread && cwd) claimLocked(record)
        return save(record)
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
    finish(id, automatic = false) {
      return change((current) => {
        if (!current || current.id !== id) return false
        if (current.reason === 'handoff') throw Error('Parent acknowledgement required')
        if (
          automatic &&
          (current.reason === 'parked' ||
            current.gate?.pending?.until > Date.now() ||
            (current.kind === 'main' && records().some((r) => r.parentId === id)))
        )
          return false
        unlinkSync(file)
        return true
      })
    },
  }
}
