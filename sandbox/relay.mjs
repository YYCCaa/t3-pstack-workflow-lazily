import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'

export const limit = 8 * 1024 * 1024

export async function send(stream, message) {
  const line = JSON.stringify(message) + '\n'
  if (Buffer.byteLength(line) > limit) throw Error('Oversized relay frame')
  if (!stream.write(line)) await once(stream, 'drain')
}

export async function* frames(stream) {
  let parts = []
  let size = 0
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end < 0 ? chunk.length : end)
      size += part.length
      if (size > limit) throw Error('Oversized relay frame')
      parts.push(part)
      if (end < 0) break
      yield JSON.parse(Buffer.concat(parts).toString())
      parts = []
      size = 0
      start = end + 1
    }
  }
  if (size) throw Error('Incomplete relay frame')
}

export async function serve(route, launch) {
  let pending
  const server = createServer(async (req, res) => {
    const path = route(req.url)
    if (!path || pending || req.method !== 'POST' || req.headers['content-encoding'])
      return res.writeHead(403).end()
    pending = res
    try {
      let size = 0
      const chunks = []
      for await (const data of req) {
        if ((size += data.length) > limit) throw Error('Oversized request')
        chunks.push(data)
      }
      await send(process.stdout, { path, request: JSON.parse(Buffer.concat(chunks).toString()) })
    } catch {
      process.exit(1)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { args, env } = launch('http://127.0.0.1:' + server.address().port)
  const child = spawn(process.argv[2], args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })

  async function output() {
    for await (const rpc of frames(child.stdout)) await send(process.stdout, { rpc })
  }
  async function input() {
    for await (const frame of frames(process.stdin)) {
      if (frame.rpc) await send(child.stdin, frame.rpc)
      else {
        pending.writeHead(200, { 'content-type': 'text/event-stream' })
        pending.end(frame.sse)
        pending = undefined
      }
    }
  }
  try {
    await Promise.race([input(), output()])
  } finally {
    child.kill()
    server.closeAllConnections()
    server.close()
    process.exit()
  }
}
