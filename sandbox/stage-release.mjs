import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const [checkout, client, destination] = process.argv.slice(2).map(p => realpathSync.native(dirname(resolve(p))) + '/' + basename(p))
const server = join(checkout, 'apps/server')
for (const file of readdirSync(join(server, 'dist')).filter(f => f.endsWith('.mjs'))) {
  if (readFileSync(join(server, 'dist', file)).includes('t3RunSubscriptionProbe'))
    throw Error('Rebuild without subscription diagnostics before staging')
}
const root = resolve(destination)
const revision = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (revision !== '64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff' || existsSync(root)) throw Error('Expected a new release directory and T3 v0.1.16')
const { selectCliRuntimeExternalDependencies } = await import(pathToFileURL(join(checkout, 'scripts/lib/cli-external-packages.ts')))
const pkg = path => JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
const copy = (a,b) => cpSync(a,b,{ recursive: true, errorOnExist: true, force: false })
const versions = {}
const packages = new Map()
function install(from, to, name, optional = false) {
  let directory = from
  while (!existsSync(join(directory, 'node_modules', name, 'package.json'))) {
    if (dirname(directory) === directory) {
      if (optional) return
      throw Error('Missing runtime dependency ' + name)
    }
    directory = dirname(directory)
  }
  const source = realpathSync.native(join(directory, 'node_modules', name))
  const target = join(to, 'node_modules', name)
  mkdirSync(dirname(target), { recursive: true })
  if (!packages.has(source)) {
    const manifest = pkg(source)
    const id = packages.size + 1
    const folder = join(root, 'deps', String(id))
    packages.set(source, folder)
    versions[id] = name + '@' + manifest.version
    cpSync(source, folder, { recursive: true, filter: file => basename(file) !== 'node_modules' })
    const opt = manifest.optionalDependencies || {}
    for (const dep of Object.keys({ ...manifest.dependencies, ...opt })) install(source, folder, dep, dep in opt)
  }
  symlinkSync(packages.get(source), target, 'junction')
}
mkdirSync(root)
copy(process.execPath, join(root, 'bin/node.exe'))
copy(join(server, 'dist'), join(root, 'server/dist'))
copy(client, join(root, 'server/dist/client'))
copy(join(server, 'package.json'), join(root, 'server/package.json'))
const external = selectCliRuntimeExternalDependencies(pkg(server).dependencies)
for (const name of [...Object.keys(external), '@anthropic-ai/claude-agent-sdk']) install(server, join(root, 'server'), name)
for (const name of ['@microsoft/mxc-sdk', 'koffi']) install(import.meta.dirname, join(root, 'sandbox'), name)
const files = {}
function moduleFile(path) {
  const source = resolve(import.meta.dirname, path)
  if (files[source]) return
  const bytes = readFileSync(source)
  files[source] = createHash('sha256').update(bytes).digest('hex')
  copy(source, join(root, 'sandbox', path))
  for (const [,dep] of bytes.toString().matchAll(/(?:from\s+|import\()['"](\.{1,2}\/[^'"]+\.mjs)['"]/g))
    moduleFile(join(dirname(path), dep))
}
moduleFile('preload.mjs')
writeFileSync(join(root,'manifest.json'), JSON.stringify({ revision, versions, files }, null, 2))
console.log({ root, packages: packages.size, modules: Object.keys(files).length })
