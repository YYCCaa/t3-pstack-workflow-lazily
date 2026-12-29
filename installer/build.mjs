import { execFileSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, writeFileSync, createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { createHash } from 'node:crypto'

const repo = dirname(import.meta.dirname)
const output = resolve(process.argv[2] || join(tmpdir(), 'T3-Pstack-Setup.exe'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const tmp = mkdtempSync(join(tmpdir(), 'pstack-build-'))
const read = name => readFileSync(join(repo, name))
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0'))
const project = new Map()
function add(name) {
  const file = join(repo, name)
  if (!tracked.has(name) || !lstatSync(file).isFile() || realpathSync.native(file) !== file)
    throw Error('Expected a tracked regular file ' + name)
  project.set(name, read(name))
}
for (const name of [...tracked].sort()) {
  if (/^(plugin|profiles|licenses)\//.test(name)) add(name)
}
add('installer/install.mjs')
add('installer/codex.mjs')
project.set('bin/node.exe', readFileSync(process.execPath))
const hashes = Object.fromEntries([...project].map(([name, bytes]) => [name, sha(bytes)]))
const manifest = Buffer.from(JSON.stringify({ files: hashes }, null, 2))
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
