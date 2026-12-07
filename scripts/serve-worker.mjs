import http from 'node:http'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { Readable } from 'node:stream'

let listener
vm.runInNewContext(await readFile('deploy/edgeone-worker.js', 'utf8'), {
  addEventListener: (type, callback) => { if (type === 'fetch') listener = callback },
  fetch, Request, Response, Headers, URL, URLSearchParams, ReadableStream,
  Uint8Array, atob, AbortController, AbortSignal, setTimeout, clearTimeout,
})
http.createServer(async (incoming, outgoing) => {
  try {
    const controller = new AbortController()
    outgoing.on('close', () => controller.abort())
    const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : Readable.toWeb(incoming)
    const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
      method: incoming.method, headers: incoming.headers, signal: controller.signal,
      ...(body ? { body, duplex: 'half' } : {}),
    })
    let pending
    listener({ request, respondWith: response => { pending = response } })
    const response = await pending
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing)
    else outgoing.end()
  } catch {
    outgoing.writeHead(500)
    outgoing.end('Worker failed')
  }
}).listen(4173, '127.0.0.1', () => console.log('Local: http://127.0.0.1:4173'))
