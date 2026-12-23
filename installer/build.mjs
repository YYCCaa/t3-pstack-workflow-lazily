import { execFileSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, writeFileSync, createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { runtime, sha } from './runtime.mjs'

const repo = dirname(import.meta.dirname)
const output = resolve(process.argv[2] || join(tmpdir(), 'T3-Pstack-Setup.exe'))
const input = process.argv[3] || join(process.env.LOCALAPPDATA, 'Programs/T3WorkerSandbox/releases/0.1.16-r5')
const pinned = 'c79ed8764cb4a4ffe19285ebbb5a3795c067c560fede3e84ea85ea2a53f6879c'
const { files, links } = runtime(input)
const tmp = mkdtempSync(join(tmpdir(), 'pstack-build-'))
const read = name => readFileSync(join(repo, name))
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0'))
const project = new Map()
// The pinned r5 bundle predates the main idle timeout in workerSandbox.ts.txt.
const layer = 'server/dist/runtimeLayer-BBIp31fs.mjs'
const original = readFileSync(files.get(layer))
const marker = 'providerSessionId:s,canResumeAfterRestart:!1,providerSession:'
const source = original.toString()
if (source.split(marker).length !== 2 || !source.includes('function protectedAdapter(e,t,n,r,i)'))
  throw Error('Unexpected r5 protected adapter')
project.set(layer, Buffer.from(source.replace(marker,
  'providerSessionId:s,canResumeAfterRestart:!1,idleTimeoutMs:r?2147483647:void 0,providerSession:')))
function add(name, dest = name) {
  const file = join(repo, name)
  if (!tracked.has(name) || !lstatSync(file).isFile() || realpathSync.native(file) !== file)
    throw Error('Expected a tracked regular file ' + name)
  project.set(dest, read(name))
}
function moduleFile(name) {
  if (project.has(name)) return
  add(name)
  const code = project.get(name).toString()
  for (const [, dep] of code.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+\.mjs)['"]/g))
    moduleFile(posix.join(posix.dirname(name), dep))
}
for (const name of [...tracked].sort()) {
  if (/^(plugin|profiles|licenses)\//.test(name)) add(name)
}
moduleFile('sandbox/preload.mjs')
moduleFile('sandbox/artifacts.mjs')
moduleFile('sandbox/desktop.mjs')
for (const name of ['serve.ps1', 'catalog.ps1', 'login-task.ps1']) add('sandbox/' + name, 'ops/' + name)
for (const name of ['install.mjs', 'codex.mjs', 'shortcuts.ps1', 'backend.ps1']) add('installer/' + name)
const hashes = Object.fromEntries([...project].map(([name, bytes]) => [name, sha(bytes)]))
const manifest = Buffer.from(JSON.stringify({ runtime: pinned, links, files: hashes }, null, 2))
const id = sha(manifest).slice(0, 16)

function* archive() {
  function* entry(name, data) {
    const header = Buffer.alloc(8)
    header.writeUInt32LE(Buffer.byteLength(name))
    header.writeUInt32LE(data.length, 4)
    yield header
    yield Buffer.from(name)
    yield data
  }
  const hashes = []
  for (const [name, path] of files) {
    const bytes = name === layer ? original : readFileSync(path)
    hashes.push([name, sha(bytes)])
    if (name !== layer) yield* entry('release/' + name, bytes)
  }
  if (sha(JSON.stringify({ hashes, links })) !== pinned) throw Error('Expected the reviewed v0.1.16-r5 runtime')
  for (const [name, bytes] of project) yield* entry('release/' + name, bytes)
  yield* entry('release/manifest.json', manifest)
  yield Buffer.alloc(8)
}

try {
  const bundle = join(tmp, 'bundle.gz')
  await pipeline(archive(), createGzip({ level: 2 }), createWriteStream(bundle))
  const payload = readFileSync(bundle)
  const source = read('installer/Setup.cs').toString().replace('PAYLOAD_SIZE', payload.length)
    .replace('PAYLOAD_HASH', sha(payload)).replace('RELEASE_ID', id)
  writeFileSync(join(tmp, 'Setup.cs'), source)
  const sdk = execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).trim().split(/\r?\n/).at(-1)
  const [, version, base] = /^(\S+) \[(.*)\]$/.exec(sdk)
  const framework = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319')
  execFileSync('dotnet', [join(base, version, 'Roslyn/bincore/csc.dll'), '/nologo', '/noconfig',
    '/nostdlib', '/deterministic', '/optimize', '/platform:x64', '/out:Setup.exe',
    ...['mscorlib', 'System', 'System.Core'].map(name => '/r:' + join(framework, name + '.dll')), 'Setup.cs'],
    { cwd: tmp, stdio: 'inherit' })
  const executable = join(tmp, 'Setup.exe')
  writeFileSync(executable, payload, { flag: 'a' })
  copyFileSync(executable, output)
  console.log({ output, id, sha256: sha(readFileSync(output)) })
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
