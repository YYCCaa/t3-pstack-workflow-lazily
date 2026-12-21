import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { gitExe, prepare } from './worktree.mjs'

export const testerLayout = { artifactBase: 'tester/f6b850d2-7809-4f53-a749-273458ce8751/inspect/2026-12-21T00-00-00.000Z/' }

export function fixture(t) {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 't3 sandbox-'))
  t.after(() => rmSync(home, { force: true, recursive: true, maxRetries: 5 }))
  const repo = join(home, 'parent')
  mkdirSync(repo)
  const git = (...args) => execFileSync(gitExe, ['-c', 'user.name=test', '-c', 'user.email=test@localhost',
    ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()
  git('init', '-b', 'main')
  writeFileSync(join(repo, 'tracked'), 'original')
  git('add', 'tracked')
  git('commit', '-m', 'initial')
  const base = git('rev-parse', 'HEAD')
  function worker() {
    const workerId = randomUUID().replaceAll('-', '')
    const directory = join(home, workerId)
    mkdirSync(directory)
    const tree = prepare({ repo, directory, base, workerId })
    const scratch = join(directory, 'runtime')
    const commitScratch = join(directory, 'commit')
    for (const dir of [scratch, commitScratch]) mkdirSync(dir)
    return { ...tree, role: 'implementation', directory, scratch, commitScratch, tools: [], evidence: [] }
  }
  return { repo, base, home, git, worker }
}
