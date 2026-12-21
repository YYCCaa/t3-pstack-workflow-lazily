import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { prepare } from './worktree.mjs'
import { verifyContainment } from './tools.mjs'
import { workload } from './mxc.mjs'

const [source, engine, output] = process.argv.slice(2)
const audit = resolve(output)
const repo = join(audit, 'game-source')
const feed = join(audit, 'feed')
mkdirSync(feed, { recursive: true })
if (!existsSync(repo)) execFileSync('git', ['clone', '--local', '--no-hardlinks', source, repo])
const base = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const cache = join(homedir(), '.nuget/packages')
for (const file of readdirSync(cache, { recursive: true }).filter(p => p.endsWith('.nupkg'))) {
  const src = join(cache, file)
  const out = join(feed, basename(src))
  const sha = readFileSync(src + '.sha512', 'utf8').trim()
  if (!existsSync(out)) copyFileSync(src, out)
  if (createHash('sha512').update(readFileSync(out)).digest('base64') !== sha) throw Error('Package mismatch')
}
const workerId = randomUUID().replaceAll('-', '')
const driver = fileURLToPath(new URL('./game-driver.cjs', import.meta.url))
const directory = join(audit, workerId)
mkdirSync(directory, { recursive: true })
const dotnet = 'C:\\Program Files\\dotnet'
const a = { ...prepare({ repo: realpathSync.native(repo), directory, workerId, base }),
  role: 'tester', directory, tools: [dotnet, dirname(engine)], evidence: [feed, driver],
  scratch: join(directory, 'runtime'), commitScratch: join(directory, 'commit') }
for (const path of [a.scratch, a.commitScratch]) mkdirSync(path, { recursive: true })
console.log({ workerId, base })
await verifyContainment(a)
const result = await workload(a, [process.execPath, driver, engine, dotnet, feed], { timeoutMs: 600000 })
writeFileSync(join(directory, 'game.log'), result.stdout + '\n' + result.stderr)
console.log(result.stdout.slice(-1600), result.stderr.slice(-1200))
process.exitCode = result.exitCode
