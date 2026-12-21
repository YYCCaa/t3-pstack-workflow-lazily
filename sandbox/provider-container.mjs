import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fork } from 'node:child_process'

export function providerContainer(home, executable, script, extraFiles = []) {
  const relay = join(import.meta.dirname, script)
  const { SystemRoot } = process.env
  const environment = {
    SystemRoot, WINDIR: SystemRoot, PATH: join(SystemRoot, 'System32'),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home,
  }
  return {
    containment: { type: 'processcontainer' },
    network: { ingress: { default: 'deny', hostLoopback: 'deny' }, egress: { default: 'deny' } },
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
    environment, inheritDefaultEnvironment: false, workingDirectory: home,
    filesystem: { readonlyPaths: [process.execPath, executable, relay, join(import.meta.dirname, 'relay.mjs'), ...extraFiles],
      readwritePaths: [home] },
    command: [process.execPath, relay, executable].map(p => '"' + p + '"').join(' '),
    timeoutMs: 300000,
  }
}

export async function privateTurn(provider, container, run, options, prepare) {
  options.signal?.throwIfAborted()
  const home = mkdtempSync(join(tmpdir(), 'protected-' + provider + '-'))
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  try {
    const request = container(home)
    await prepare?.(request, signal)
    signal.throwIfAborted()
    // MXC pipe reads occupy libuv workers. Keep them off the host pool used by nested tool workloads.
    const proc = fork(join(import.meta.dirname, 'provider-io.mjs'), [], {
      execArgv: [], cwd: home, env: request.environment, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
    })
    const exit = new Promise(resolve => {
      proc.once('exit', resolve)
      proc.on('error', err => {
        controller.abort(err)
        if (!proc.pid) resolve()
      })
    })
    proc.stdin.on('error', err => controller.abort(err))
    proc.stdout.on('error', err => controller.abort(err))
    try {
      proc.send(request)
      signal.throwIfAborted()
      const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      return await Promise.race([run(proc.stdin, proc.stdout, options, signal, home), aborted,
        exit.then(() => { throw Error(provider + ' exited early') })])
    } finally {
      controller.abort()
      if (proc.connected) proc.disconnect()
      proc.stdin.destroy()
      proc.stdout.resume()
      const kill = setTimeout(() => proc.kill(), 3000)
      let deadline
      try {
        await Promise.race([exit, new Promise((_, reject) => {
          deadline = setTimeout(() => reject(Error(provider + ' helper did not exit')), 6000)
        })])
      } finally {
        clearTimeout(kill)
        clearTimeout(deadline)
        proc.stdout.destroy()
        proc.unref()
      }
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}
