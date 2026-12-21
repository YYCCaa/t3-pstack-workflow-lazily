import { once } from 'node:events'
import { probe, spawn } from '@microsoft/mxc-sdk/v1'

const disconnected = once(process, 'disconnect')
const [request] = await Promise.race([once(process, 'message'), disconnected])
if (!request) process.exit(1)
const check = await probe(request)
if (!process.connected || check.tier !== 'base-container' || check.warnings.length) process.exit(1)
const proc = await spawn(request)
const { standardInput, standardOutput, standardError } = proc
const exit = proc.wait()
try {
  if (proc.warnings.length) throw Error('MXC workload returned warnings')
  standardInput.on('error', () => proc.kill())
  standardError.resume()
  process.stdin.pipe(standardInput)
  standardOutput.pipe(process.stdout)
  await Promise.race([exit, disconnected])
} finally {
  proc.kill()
  await exit.finally(() => proc.dispose())
  process.stdin.destroy()
  if (process.connected) process.disconnect()
}
