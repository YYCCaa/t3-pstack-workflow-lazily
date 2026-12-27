// Rebuilds the tracked plugin/ and profiles/ from the installer's originals. Never touches an installed plugin.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { files, prepare } from './prepare.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const walk = (root, read) => new Map(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => [relative(root, path).replaceAll('\\', '/'), path])
  .map(([name, path]) => [name, read(name, path)]))

// The files this repository should track, by path. profiles/ holds only what differs from the Codex plugin.
export function snapshot(backup) {
  const temp = mkdtempSync(join(tmpdir(), 'pstack-snapshot-'))
  try {
    const [codex, claude, antigravity] = ['codex', 'claude', 'antigravity'].map((host) => {
      const dir = join(temp, host)
      cpSync(join(backup, host), dir, { recursive: true })
      prepare(host, dir)
      // Git may check our own sources out with CRLF. The tracked copies use LF.
      return walk(dir, (name, path) => files.has(name)
        ? Buffer.from(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')) : readFileSync(path))
    })
    const same = (a, b) => a && b && a.equals(b)
    const wanted = new Map([...codex].map(([name, body]) => ['plugin/' + name, body]))
    for (const [host, own, other] of [['claude', claude, antigravity], ['antigravity', antigravity, claude]])
      for (const [name, body] of own)
        if (!same(body, codex.get(name)))
          wanted.set('profiles/' + (same(body, other.get(name)) ? 'shared' : host) + '/' + name, body)
    return wanted
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

export const tracked = () => new Map(['plugin', 'profiles'].flatMap((folder) =>
  [...walk(join(repo, folder), (name, path) => readFileSync(path))].map(([name, body]) => [folder + '/' + name, body])))

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { backup } = JSON.parse(readFileSync(join(homedir(), '.config/t3-pstack/continuity-install.json'), 'utf8'))
  const wanted = snapshot(backup)
  for (const name of tracked().keys()) if (!wanted.has(name)) rmSync(join(repo, name))
  for (const [name, body] of wanted) {
    mkdirSync(dirname(join(repo, name)), { recursive: true })
    writeFileSync(join(repo, name), body)
  }
}
