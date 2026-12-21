import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

// Run only in a disposable overlaid source checkout. Never stage this diagnostic build.
const cwd = resolve(process.argv[2], 'apps/server')
const file = join(cwd, 'src/orchestration-v2/ProviderAdapterRegistry.ts')
const source = readFileSync(file, 'utf8')
const marker = 'return ProviderAdapterRegistryV2.of({'
if (source.split(marker).length !== 2 || !source.includes('...sandboxBinding(instance, instances.getInstance)'))
  throw Error('Expected T3 v0.1.16 with the subscription overlay')
const injected = source.replace(marker, [
  'globalThis.t3RunSubscriptionProbe(async id => {',
  '  const instance = await Effect.runPromise(instances.getInstance(id));',
  '  if (!instance?.enabled) throw Error("Disabled instance");',
  '  const snapshot = await Effect.runPromise(instance.snapshot.getSnapshot);',
  '  return { snapshot, ...sandboxBinding(instance, instances.getInstance) };',
  '});', marker,
].join('\n'))
try {
  writeFileSync(file, injected)
  execFileSync('cmd.exe', ['/d', '/c', '..\\..\\node_modules\\.bin\\vp.cmd pack'], { cwd, stdio: 'inherit', windowsHide: true })
} finally {
  if (readFileSync(file, 'utf8') === injected) writeFileSync(file, source)
}
