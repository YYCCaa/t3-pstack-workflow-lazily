import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { pinFile } from './handles.mjs'

const isOid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
const text = value => typeof value === 'string' && value.isWellFormed() && value.trim() && !value.includes('\0')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function component(name) {
  return name && !/[<>:"\\|?*\x00-\x1f~]|[. ]$/.test(name)
    && !/^(?:\.git|\.gitmodules)$/i.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)
}

function validate(a, request, journal) {
  if (a.role !== 'implementation' || !text(a.assignmentId) || !Number.isSafeInteger(a.generation)
    || a.generation < 1 || !text(a.workerId) || !/^[a-zA-Z0-9_-]+$/.test(a.workerId)
    || !component(a.workerId) || a.ref !== 'refs/heads/workers/' + a.workerId + '/run'
    || ![a.cwd, a.gitDir, a.commonDir, a.commitScratch, journal].every(isAbsolute)
    || !Array.isArray(a.allowedPaths)) throw new Error('Invalid implementation assignment')

  if (!request || Object.keys(request).sort().join() !== 'expectedTip,message,paths,requestId'
    || !text(request.requestId) || !text(request.message) || !isOid(request.expectedTip)
    || !Array.isArray(request.paths) || !request.paths.length) {
    throw new Error('Invalid commit request')
  }
  const allowed = new Set(a.allowedPaths)
  const seen = new Set()
  for (const path of request.paths) {
    if (!text(path) || !path.split('/').every(component) || !allowed.has(path)
      || seen.has(path.toLowerCase())) throw new Error('Invalid or unauthorized commit path')
    seen.add(path.toLowerCase())
  }
}

async function optional(action) {
  try {
    return await action()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function validateFile(root, path, locks) {
  const target = join(root, path)
  let file = root
  for (const part of path.split('/')) {
    const parent = file
    file = join(parent, part)
    const entry = await optional(() => lstat(file, { bigint: true }))
    if (!entry) return // An explicit deletion must still appear in the staged diff.
    if (entry.isSymbolicLink() || !(await readdir(parent)).includes(part)
      || relative(file, await realpath(file))) throw new Error('Redirected commit path')
    if (file !== target) {
      if (!entry.isDirectory() || await optional(() => lstat(join(file, '.git')))) {
        throw new Error('Invalid directory or nested repository')
      }
      continue
    }
    if (!entry.isFile() || entry.nlink !== 1n) throw new Error('Expected a regular file with one link')
    locks.push(pinFile(file))
    const handle = await open(file, 'r')
    try {
      const actual = await handle.stat({ bigint: true })
      if (entry.dev !== actual.dev || entry.ino !== actual.ino || actual.nlink !== 1n) {
        throw new Error('File identity changed')
      }
    } finally {
      await handle.close()
    }
  }
}

export const supportedConfig = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase)$/,
  /^core\.(autocrlf|eol|safecrlf|longpaths|precomposeunicode)$/,
  /^extensions\.objectformat$/, /^user\.(name|email)$/,
  /^remote\..+\.(url|fetch|pushurl)$/, /^branch\..+\.(remote|merge|t3-merge-base)$/,
]

async function verifyCheckout(a, git) {
  const config = await git(['config', '--local', '--no-includes', '--name-only', '--null', '--list'])
  if (config.split('\0').some(key => key && !supportedConfig.some(pattern => pattern.test(key)))) {
    throw new Error('Unsupported Git configuration')
  }
  const mapping = await git(['rev-parse', '--path-format=absolute', '--show-toplevel',
    '--absolute-git-dir', '--git-common-dir', '--show-ref-format'])
  const [cwd, gitDir, commonDir, backend] = mapping.trimEnd().split(/\r?\n/)
  if (backend !== 'files' || relative(a.cwd, cwd) || relative(a.gitDir, gitDir)
    || relative(a.commonDir, commonDir) || !relative(a.gitDir, a.commonDir)) {
    throw new Error('Unexpected Git worktree mapping or ref format')
  }
  const pointer = join(a.cwd, '.git')
  if (!(await lstat(pointer)).isFile()) throw new Error('Invalid worktree pointer')
  const forward = (await readFile(pointer, 'utf8')).trimEnd()
  const back = (await readFile(join(a.gitDir, 'gitdir'), 'utf8')).trimEnd()
  if (!forward.startsWith('gitdir: ') || !isAbsolute(forward.slice(8)) || relative(a.gitDir, forward.slice(8))
    || !isAbsolute(back) || relative(pointer, back)) throw new Error('Changed worktree pointer')
  for (const name of ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD',
    'rebase-merge', 'rebase-apply', 'sequencer']) {
    if (await optional(() => lstat(join(a.gitDir, name)))) throw new Error('Git operation in progress')
  }
}

async function currentTip(a, git) {
  const head = await git(['symbolic-ref', '--no-recurse', 'HEAD'])
  if (head.trimEnd() !== a.ref) throw new Error('Unexpected HEAD')
  const record = await git(['for-each-ref', '--format=%(objectname) %(objecttype) %(symref) %(refname)', a.ref])
  const tip = record.split(' ')[0]
  if (!isOid(tip) || record.trimEnd() !== tip + ' commit  ' + a.ref) {
    throw new Error('Expected direct worker branch')
  }
  return tip
}

const diffOptions = ['--raw', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none']
const staged = (git, tip) => git(['diff-index', '--cached', ...diffOptions, tip, '--'])

function verifyDiff(raw, paths) {
  const remaining = new Set(paths)
  const fields = raw.split('\0')
  if (fields.pop() !== '') throw new Error('Invalid Git diff')
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:(000000|100644|100755) (000000|100644|100755) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(fields[i])
      || !remaining.delete(fields[i + 1])) throw new Error('Unexpected changed path or file type')
  }
  if (remaining.size) throw new Error('Missing or unchanged commit paths')
}

async function stage(a, { expectedTip, paths }, git) {
  const locks = []
  await mkdir(a.commitScratch, { recursive: true })
  const index = join(a.commitScratch, randomUUID() + '.index')
  const run = (args, stdin) => git(args, { env: { GIT_INDEX_FILE: index }, stdin })
  try {
    for (const path of paths) await validateFile(a.cwd, path, locks)
    await run(['read-tree', expectedTip])
    const input = paths.join('\0') + '\0'
    const attributes = (await run(['check-attr', '-z', '--stdin', 'filter'], input)).split('\0')
    if (attributes.length !== 3 * paths.length + 1 || paths.some((path, i) =>
      attributes[3 * i] !== path || attributes[3 * i + 1] !== 'filter'
      || !['unspecified', 'unset'].includes(attributes[3 * i + 2]))) {
      throw new Error('Unsupported Git filter')
    }
    await run(['update-index', '--add', '--remove', '-z', '--stdin'], input)
    verifyDiff(await staged(run, expectedTip), paths)
    const tree = (await run(['write-tree'])).trim()
    if (!isOid(tree)) throw new Error('Invalid tree ID')
    return tree
  } finally {
    for (const release of locks) release()
    await rm(index, { force: true })
  }
}

async function verifyProposal(git, { oldTip, newTip, treeId, paths }) {
  if (!isOid(newTip) || !isOid(treeId)) throw new Error('Invalid proposal')
  const commit = await git(['cat-file', 'commit', newTip])
  if (!commit.startsWith('tree ' + treeId + '\nparent ' + oldTip + '\nauthor ')) {
    throw new Error('Unexpected commit tree or parent')
  }
  verifyDiff(await git(['diff-tree', '-r', '--no-commit-id', ...diffOptions, oldTip, newTip, '--']), paths)
}

async function persist(file, record) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID()
  await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true })
  await rename(temp, file)
}

// The host locks this assignment and freezes checkout writers for the entire call.
export async function commit(assignment, request, services) {
  const a = structuredClone(assignment)
  request = structuredClone(request)
  validate(a, request, services.journal)
  const { requestId, expectedTip: oldTip, paths, message } = request
  const file = join(services.journal, digest([a.assignmentId, requestId]) + '.json')
  const input = digest([a.assignmentId, a.generation, a.ref, a.cwd, a.gitDir, a.commonDir,
    requestId, oldTip, paths, message])
  const git = (args, options) => services.git([
    '--no-lazy-fetch', '--no-replace-objects', '--literal-pathspecs',
    '-c', 'safe.directory=', '-c', 'safe.directory=' + a.cwd,
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=T3 Worker', '-c', 'user.email=worker@t3.invalid', ...args,
  ], options)

  await services.assertCurrent()
  const saved = await optional(() => readFile(file, 'utf8'))
  const proposal = saved === undefined ? undefined : JSON.parse(saved)
  if (saved !== undefined && (proposal?.input !== input || proposal.requestId !== requestId
    || proposal.oldTip !== oldTip)) throw new Error('Commit request ID conflict')
  if (a.expectedTip !== oldTip && (!proposal || a.expectedTip !== proposal.newTip)) {
    throw new Error('Stale assignment tip')
  }
  await verifyCheckout(a, git)
  const tip = await currentTip(a, git)
  let result = proposal && { oldTip, newTip: proposal.newTip, treeId: proposal.treeId, paths }
  if (tip === oldTip && a.expectedTip === oldTip) {
    if (await staged(git, oldTip)) throw new Error('Unexpected staged edits')
    if (result) await verifyProposal(git, result)
    const treeId = proposal?.treeId ?? await stage(a, request, git)
    if (await services.check(treeId) !== true) throw new Error('Required tree check failed')
    if (!proposal) {
      const newTip = (await git(['commit-tree', treeId, '-p', oldTip], { stdin: message })).trim()
      if (!isOid(newTip)) throw new Error('Invalid commit ID')
      result = { oldTip, newTip, treeId, paths }
      await persist(file, { requestId, input, oldTip, newTip, treeId })
    }
    await services.assertCurrent()
    await git(['update-ref', '--no-deref', a.ref, result.newTip, oldTip])
  } else if (!result || tip !== result.newTip) {
    throw new Error('Stale worker branch, parent reconciliation required')
  }

  await services.assertCurrent()
  if (await currentTip(a, git) !== result.newTip) throw new Error('Branch moved after publication')
  await verifyProposal(git, result)
  if (await staged(git, result.newTip)) {
    if (await staged(git, oldTip)) throw new Error('Unexpected staged edits during recovery')
    await git(['read-tree', result.newTip])
    if (await staged(git, result.newTip)) throw new Error('Index reconciliation failed')
  }
  return result
}
