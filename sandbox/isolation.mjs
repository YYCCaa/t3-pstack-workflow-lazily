import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawn } from '@microsoft/mxc-sdk/v1'
import { fixture } from './fixture.mjs'

export async function checkIsolation(t, container) {
  const { repo, worker } = fixture(t)
  const { scratch } = worker()
  let connected = false
  const listener = createServer(socket => { connected = true; socket.destroy() })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => listener.close())
  const target = resolve(repo, 'tracked')
  const request = container(scratch)
  const proc = await spawn({ ...request, command: '"' + process.execPath + '" -', timeoutMs: 15000 })
  try {
    let stdout = ''
    proc.standardOutput.on('data', chunk => { stdout += chunk })
    proc.standardInput.end(`
      const assert = require('node:assert/strict'), fs = require('node:fs')
      const target = ${JSON.stringify(target)}
      const denied = fn => assert.throws(fn, e => ['EACCES', 'EPERM'].includes(e.code))
      fs.writeFileSync('scratch', 'allowed')
      denied(() => fs.readFileSync(target))
      denied(() => fs.writeFileSync(target, 'forbidden'))
      denied(() => fs.readFileSync(${JSON.stringify(resolve('registry.mjs'))}))
      for (const key of ['T3CODE_THREAD_ID', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'])
        assert.equal(process.env[key], undefined)
      const socket = require('node:net').connect(${listener.address().port}, '127.0.0.1')
      socket.once('connect', () => { throw Error('Reached host') })
      socket.once('error', () => console.log('blocked'))
    `)
    assert.deepEqual(await proc.wait(), { exitCode: 0, timedOut: false })
    assert.equal(stdout.trim(), 'blocked')
    assert.equal(connected, false)
    assert.equal(readFileSync(target, 'utf8'), 'original')
  } finally {
    proc.dispose()
  }
}
