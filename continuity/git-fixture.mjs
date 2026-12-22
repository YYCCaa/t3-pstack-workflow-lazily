import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

// Nested Git calls that discard GIT_* still read the fixture's private HOME.
export function gitFixture(home, ...paths) {
  const config = join(home, '.gitconfig')
  for (const path of paths)
    appendFileSync(config, '[safe]\n\tdirectory = ' + JSON.stringify(path.replaceAll('\\', '/')) + '\n')
  return { HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: config }
}

export function useGitConfig(t, config) {
  const before = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = config.GIT_CONFIG_GLOBAL
  t.after(() => {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = before
  })
}
