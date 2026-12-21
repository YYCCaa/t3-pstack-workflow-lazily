import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { store } from '../continuity/store.mjs'
import { prepare, checkedRoot, gitExe } from './worktree.mjs'
import { tool, verifyContainment } from './tools.mjs'
import { checkpointFile, commitGit, workload } from './mxc.mjs'
import { checkpointLayout } from './audit.mjs'
import { auditDirectory, saveCheckpoint } from './checkpoint.mjs'
import { artifactBase, reserveArtifacts } from './artifacts.mjs'

const uuid = () => randomUUID().replaceAll('-', '')
const policyVersion = 'mxc-2'

export function host({ root, registry, authorize, enabled, check, transcript, onRegistered, onPublished }) {
  checkedRoot(root)
  const db = new DatabaseSync(join(root, 'assignments.sqlite'))
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, key TEXT UNIQUE, data TEXT);' +
    "CREATE UNIQUE INDEX IF NOT EXISTS generation ON jobs(json_extract(data,'$.workerId'),json_extract(data,'$.generation'));" +
    'CREATE TABLE IF NOT EXISTS events (ts INTEGER, id TEXT, version TEXT, op TEXT, reason TEXT)')
  const running = new Map()
  const instance = uuid()
  const jobData = id => db.prepare('SELECT data FROM jobs WHERE id=?').get(id)?.data
  const read = id => JSON.parse(jobData(id) ?? 'null')
  const event = (a, op, reason) => db.prepare('INSERT INTO events VALUES (?,?,?,?,?)')
    .run(Date.now(), a.assignmentId, a.policyVersion, op, reason)
  function save(a, status) {
    a.status = status
    db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify(a), a.assignmentId)
    event(a, 'state', status)
  }
  const worker = a => store(registry, a.childThread, thread =>
    ![...running.values()].some(s => s.a.childThread === thread) &&
    !!db.prepare("SELECT 1 FROM jobs WHERE json_extract(data,'$.childThread')=? AND json_extract(data,'$.status')='stopped'").get(thread))
  function parent(a, requireBinding = false) {
    const owner = store(registry, a.parentThread)
    const r = owner.read()
    if (enabled() !== true || r?.id !== a.parentId ||
      authorize(a.parentThread, a.parentId, a.assignmentId, a.childThread, requireBinding, a) !== true)
      throw Error('Parent authority revoked')
    if (r.sandbox) {
      const parentSession = running.get(r.assignmentId)
      if (!parentSession?.a.canDelegate || parentSession.a.childThread !== a.parentThread)
        throw Error('Delegation unavailable')
      current(parentSession)
    } else if (r.kind !== 'main' || !owner.canWrite(r)) throw Error('Parent authority revoked')
    return r
  }
  function current(s, operation = 'verify', progress) {
    const { a, controller } = s
    controller.signal.throwIfAborted()
    parent(a, s.bound || operation !== 'verify')
    if (a.status !== 'active' || running.get(a.assignmentId) !== s || jobData(a.assignmentId) !== JSON.stringify(a))
      throw Error('Stale session')
    const record = worker(a).sandboxCall(a, operation, progress)
    if (record.role !== a.role || record.cwd !== a.cwd || record.thread !== a.childThread ||
        record.parentThread !== a.parentThread || record.parentId !== a.parentId || record.goal !== a.goal ||
        (a.artifactBase && artifactBase(record) !== a.artifactBase)) throw Error('Stale registration')
    return record
  }
  async function call(s, input) {
    const { a, controller } = s
    const request = structuredClone(input)
    const op = request.op
    const adding = op === 'artifact'
    if (!adding && s.busy) throw Error('Assignment busy')
    const checkpoint = op === 'checkpoint'
    let record
    s.bound = true
    try { record = current(s, checkpoint ? 'verify' : 'tool') } catch (err) {
      event(a, 'admission', 'stale ownership')
      throw err
    }
    const execute = async () => {
      if (adding) {
        if (!s.artifacts) throw Error('Unavailable tool')
        return s.artifacts.add(request, controller.signal)
      }
      if (checkpoint || (op === 'read' && request.path === s.layout.file)) {
        s.audit ??= auditDirectory(s.project, a.empty, s.layout)
        s.audit.validate()
        if (!checkpoint) return checkpointFile(a, s.audit.directory, controller.signal)
        await saveCheckpoint(a, s.audit.directory, controller.signal, record, request)
        return current(s, 'checkpoint', request).steps
      }
      if (op === 'transcript') {
        if (!transcript || a.role !== 'auditor') throw Error('Unavailable transcript')
        return transcript(a.assignmentId)
      }
      if (op === 'commit') {
        if (!check || a.role !== 'implementation') throw Error('Commit unavailable')
        const { commit } = await import('./commit.mjs')
        const runGit = commitGit(a)
        const result = await commit(a, request.request, {
          journal: a.journal, assertCurrent: () => current(s),
          git: async (args, options) => {
            const publish = args.includes('update-ref')
            if (publish) s.pending = request.request
            const output = await runGit(args, options)
            if (publish) await onPublished?.(a.assignmentId)
            return output
          },
          check: async tree => {
            a.proposedTree = tree
            delete a.checkedTree
            save(a, 'active')
            const verified = await workload(a, [gitExe, 'fsck', '--strict', '--no-dangling', tree],
              { signal: controller.signal })
            if (verified.exitCode || verified.stderr || await check(a.assignmentId, tree) !== true)
              return false
            current(s)
            a.checkedTree = tree
            save(a, 'active')
            return true
          },
        })
        a.expectedTip = result.newTip
        s.pending = undefined
        save(a, a.status)
        const remaining = await workload(a, [gitExe, 'status', '--porcelain', '-z', '-uall'])
        if (remaining.exitCode) throw Error('Could not read remaining edits')
        return { ...result, remaining: remaining.stdout.split('\0').filter(Boolean) }
      }
      return tool(a, request, controller.signal)
    }
    const pending = execute()
    if (adding) s.adds.add(pending)
    else s.busy = pending
    try {
      const result = await pending
      current(s)
      event(a, ['shell','edit','read','patch','digest','commit','transcript','checkpoint','artifact'].includes(op) ? op : 'unknown',
        !result?.exitCode ? 'ok' : /\b(EPERM|EACCES)\b/.test(result.stderr) ? 'filesystem denied' :
          /\bENOENT\b/.test(result.stderr) ? 'unavailable tool' : 'workload error')
      return result
    } catch (error) {
      event(a, 'tool', error.message.startsWith('Unavailable') ? 'unavailable tool' : 'denied or failed')
      throw error
    } finally {
      if (adding) s.adds.delete(pending)
      else s.busy = null
    }
  }

  async function stop(id) {
    const s = running.get(id)
    if (!s) {
      const job = read(id)
      if (!job || job.status === 'stopped') return
      throw Error('No live owner. Reconcile this assignment before reuse')
    }
    if (s.stopping) return s.stopping
    s.stopping = (async () => {
      save(s.a, 'stopping')
      s.controller.abort()
      clearInterval(s.watch)
      await Promise.all([...running.values()].filter(c => c.a.parentThread === s.a.childThread)
        .map(c => stop(c.a.assignmentId)))
      await Promise.allSettled([s.busy, s.start, ...s.adds])
      s.artifacts?.release()
      const { a } = s
      try {
        if (a.gitDir && readFileSync(join(a.refDir, 'run'), 'utf8').trim() !== a.expectedTip) {
          if (!s.pending) throw Error('Unexplained branch change')
          const { commit } = await import('./commit.mjs')
          const result = await commit(a, s.pending, {
            journal: a.journal, git: commitGit(a), check: async () => false,
            assertCurrent() {
              const stored = read(id)
              if (stored.instance !== instance || stored.generation !== a.generation || stored.status !== 'stopping')
                throw Error('Stale reconciliation')
            },
          })
          a.expectedTip = result.newTip
          event(a, 'commit', 'reconciled after cancellation')
        }
      } catch (cause) {
        save(a, 'reconciliation-required')
        throw Error('Reconcile the pending commit before releasing the checkout', { cause })
      }
      const r = worker(s.a).read()
      if (r?.assignmentId === id) worker(s.a).finish(r.id)
      save(s.a, 'stopped')
      running.delete(id)
    })()
    return s.stopping
  }

  async function start(s) {
    const { a, controller } = s
    const r = parent(a)
    s.project = r.sandbox ? running.get(r.assignmentId).project : r.cwd
    const directory = join(root, a.workerId)
    mkdirSync(directory, { recursive: true })
    Object.assign(a, prepare({ repo: r.cwd, directory, workerId: a.workerId,
      base: a.expectedTip, resume: !!a.previous || !!a.cwd }), {
      directory, scratch: join(directory, 'scratch-' + a.generation),
      commitScratch: join(directory, 'git-' + a.generation),
      journal: join(directory, 'journal-' + a.generation),
    })
    for (const path of [a.scratch, a.commitScratch, a.journal]) mkdirSync(path, { recursive: true })
    save(a, 'prepared')
    const record = worker(a).registerSandbox(a)
    a.recordId = record.id
    const layout = checkpointLayout(record.id)
    if (a.role !== 'implementation') {
      a.artifactBase = artifactBase(record)
      layout.artifactBase = a.artifactBase
    }
    s.layout = Object.freeze(layout)
    save(a, 'registered')
    await onRegistered?.(structuredClone(a))
    controller.signal.throwIfAborted()
    await verifyContainment(a, controller.signal)
    controller.signal.throwIfAborted()
    parent(a)
    if (jobData(a.assignmentId) !== JSON.stringify(a)) throw Error('Reservation changed')
    worker(a).sandboxCall(a, 'activate')
    save(a, 'active')
    current(s)
    if (a.artifactBase) s.artifacts = reserveArtifacts(s.project, a.artifactBase)
    s.watch = setInterval(() => {
      try { current(s) } catch {
        stop(a.assignmentId).catch(() => event(a, 'stop', 'reconciliation required'))
      }
    }, 500).unref()
    return Object.freeze({ assignmentId: a.assignmentId, childThread: a.childThread, cwd: a.cwd, signal: controller.signal, layout: s.layout,
      role: a.role,
      workspace() {
        current(s)
        return { worktreePath: a.cwd, branch: a.ref.slice(11) }
      },
      generation: a.generation, bind() { current(s, 'verify'); parent(a, true); s.bound = true },
      call: input => call(s, input) })
  }

  async function dispatch(owner, request) {
    const { parentThread, parentId } = owner
    const { clientRequestId, goal, previous = null } = request
    const role = request.role === 'reviewer' ? 'auditor' : request.role
    if (!clientRequestId?.trim() || !goal?.trim() || !['implementation', 'tester', 'auditor'].includes(role))
      throw Error('Invalid dispatch')
    const key = JSON.stringify([parentId, clientRequestId])
    const spec = JSON.stringify([parentThread, role, goal, previous, owner.base, owner.allowedPaths ?? [],
      owner.tools ?? [], owner.evidence ?? [], owner.childThread, owner.assignmentId, owner.canDelegate,
      owner.instanceId, owner.model, owner.isolation, owner.driver, owner.parentSessionId])
    let a = JSON.parse(db.prepare('SELECT data FROM jobs WHERE key=?').get(key)?.data ?? 'null')
    if (a && (a.spec !== spec || a.policyVersion !== policyVersion)) throw Error('Changed dispatch')
    if (!a) {
      const prior = previous && read(previous)
      if (previous && (!prior || prior.status !== 'stopped' || prior.parentId !== parentId ||
        prior.parentThread !== parentThread || prior.role !== role || prior.expectedTip !== owner.base))
        throw Error('Invalid replacement')
      a = { parentId, parentThread, assignmentId: owner.assignmentId ?? uuid(),
        childThread: owner.childThread ?? 'sandbox:' + uuid(), role, goal, spec, previous,
        instanceId: owner.instanceId, model: owner.model, driver: owner.driver, parentSessionId: owner.parentSessionId,
        workerId: prior?.workerId ?? uuid(), generation: (prior?.generation ?? 0) + 1,
        base: owner.base, expectedTip: owner.base, policyVersion, canDelegate: owner.canDelegate === true,
        allowedPaths: [...(owner.allowedPaths ?? [])], tools: [...(owner.tools ?? [])],
        evidence: [...(owner.evidence ?? [])], status: 'reserved' }
      parent(a)
      db.prepare('INSERT INTO jobs VALUES (?,?,?)').run(a.assignmentId, key, JSON.stringify(a))
    }
    parent(a)
    const live = running.get(a.assignmentId)
    if (live && !live.stopping) return live.start
    if (!['reserved', 'prepared', 'registered'].includes(a.status))
      throw Error('Cannot restart ' + a.status + ' assignment')
    if (a.instance && a.instance !== instance) {
      try { process.kill(a.pid, 0); throw Error('Another host owns the reservation') }
      catch (err) { if (err.code !== 'ESRCH') throw err }
    }
    const old = JSON.stringify(a)
    Object.assign(a, { instance, pid: process.pid })
    if (!db.prepare('UPDATE jobs SET data=? WHERE id=? AND data=?')
      .run(JSON.stringify(a), a.assignmentId, old).changes) throw Error('Concurrent dispatch')
    const s = { a, controller: new AbortController(), adds: new Set() }
    running.set(a.assignmentId, s)
    s.start = start(s)
    try {
      return await s.start
    } catch (err) {
      if (!s.stopping) {
        s.artifacts?.release()
        save(a, 'failed')
        const r = worker(a).read()
        if (r?.assignmentId === a.assignmentId && r.sandbox) worker(a).finish(r.id)
        running.delete(a.assignmentId)
      }
      throw err
    }
  }
  function protectedThread(thread) {
    return !!db.prepare("SELECT 1 FROM jobs WHERE json_extract(data,'$.childThread')=?").get(thread)
  }
  return { dispatch, stop, read, protectedThread, async close() {
    await Promise.all([...running.keys()].map(stop))
    db.close()
  } }
}
