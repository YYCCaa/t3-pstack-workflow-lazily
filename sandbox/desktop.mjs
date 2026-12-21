import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { within } from '../continuity/store.mjs'
import { checkedRoot, gitExe, verifyFiles } from './worktree.mjs'
import { tool } from './tools.mjs'

export async function verify({ cwd, commonDir, gitDir }, [program, ...args]) {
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
