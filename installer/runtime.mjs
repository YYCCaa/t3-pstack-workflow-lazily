import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'

export const sha = bytes => createHash('sha256').update(bytes).digest('hex')

export function runtime(source) {
  const root = realpathSync.native(source)
  const files = new Map(), links = {}
  function visit(path) {
    const file = join(root, path)
    const stat = lstatSync(file)
    if (stat.isSymbolicLink()) {
      const target = relative(root, realpathSync.native(file)).replaceAll('\\', '/')
      if (!/^(?:deps\/\d+|sandbox|server)\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(path) ||
          !/^deps\/\d+$/.test(target)) throw Error('Unexpected dependency link ' + path)
      links[path] = target
    } else if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path + '/' + name)
    } else if (stat.isFile()) {
      if (!path.endsWith('.map')) files.set(path, file)
    } else throw Error('Unsupported runtime entry ' + path)
  }
  for (const dir of ['bin', 'deps', 'server', 'sandbox/node_modules']) visit(dir)
  return { files, links }
}
