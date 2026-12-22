import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sameCheckout, within } from '../continuity/store.mjs'
import { auditInput, checkTestEnvironment } from '../continuity/continuity.mjs'
import { checkedRoot, git, gitExe, verifyFiles } from './worktree.mjs'
import { mainAudit } from './audit.mjs'
import { pinAuditFile, pinDirectory } from './handles.mjs'
import { writeAuditFile } from './mxc.mjs'
import { tool } from './tools.mjs'

export async function audit(project, id, values, bind) {
  const input = auditInput(values)
  if (!input || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
    throw Error('Invalid main audit destination')
  const { base } = mainAudit(id)
  const path = base + input.path
  const parts = path.split('/')
  const name = parts.pop()
  const host = (...args) => git(project, 'NUL', ...args)
  const locks = [pinDirectory(checkedRoot(project), { projectRoot: true })]
  try {
    bind()
    if (!sameCheckout(realpathSync.native(host('rev-parse', '--show-toplevel')), project) ||
        host('ls-files', '--', ':(icase,literal)' + base) ||
        host('check-ignore', '--', base) !== base || host('check-ignore', '--', path) !== path)
      throw Error('Expected an ignored, untracked audit directory at the project root')
    let directory = project
    for (const part of parts) {
      directory = join(directory, part)
      try { mkdirSync(directory) } catch (e) { if (e.code !== 'EEXIST') throw e }
      locks.push(pinDirectory(directory))
    }
    const file = join(directory, name)
    const entry = lstatSync(file, { throwIfNoEntry: false })
    if (entry) {
      if (!entry.isFile() || entry.nlink !== 1) throw Error('Unsupported audit file or hard link')
      locks.push(pinAuditFile(file))
    }
    bind()
    await writeAuditFile(directory, name, input.text, { existing: !!entry, append: input.path === 'decisions.tsv' })
    return { path }
  } finally {
    while (locks.length) locks.pop()()
  }
}

export async function verify({ cwd, commonDir, gitDir }, [program, ...args]) {
  if (program === 'node' && args[0] === '--test') {
    checkTestEnvironment(cwd, args.slice(1))
    args.splice(1, 0, '--test-reporter=tap')
  }
  for (const path of [cwd, commonDir, gitDir]) checkedRoot(path)
  verifyFiles(cwd)
  const temp = checkedRoot(tmpdir())
  if ([cwd, commonDir, gitDir].some(root => within(root, temp))) throw Error('Unsafe temporary directory')
  const directory = mkdtempSync(join(temp, 'pstack-verify-'))
  try {
    const scratch = join(directory, 'scratch')
    const empty = join(directory, 'empty')
    mkdirSync(scratch)
    mkdirSync(empty)
    const argv = [program === 'git' ? gitExe : process.execPath, ...args]
    return await tool({ role: 'tester', cwd, commonDir, gitDir, scratch, empty, tools: [], evidence: [] },
      { op: 'shell', argv })
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}
