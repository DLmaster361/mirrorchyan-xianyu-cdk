import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve('.')
const source = await readFile('dist/edge-functions/bridge/[[path]].js', 'utf8')
assert(!source.includes('addEventListener("fetch"'), 'Makers uses onRequest, not a FetchEvent listener')
const handler = (await import(pathToFileURL(path.join(root, 'dist/edge-functions/bridge/[[path]].js')).href)).default
const sourceHandler = (await import(pathToFileURL(path.join(root, 'edge-functions/bridge/[[path]].js')).href)).default
assert.equal(typeof handler, 'function')
assert.equal(typeof sourceHandler, 'function')
assert((await readFile('dist/index.html', 'utf8')).includes('id="app"'))
assert((await readFile('dist/index.html', 'utf8')).includes('href="/favicon.svg"'))
assert((await readFile('dist/favicon.svg', 'utf8')).includes('<svg'))
const config = JSON.parse(await readFile('edgeone.json', 'utf8'))
assert.equal(config.outputDirectory, 'dist')
assert.equal(config.buildCommand, 'npm run build')

const previousFetch = globalThis.fetch
const calls = []
const mib = 1024 * 1024
try {
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.includes('/latest?')) return Response.json({ code: 0, data: { url: 'https://mirrorchyan.com/api/resources/download/mock', filesize: 10 * mib } })
    if (url.includes('/download/mock')) return new Response(new Uint8Array(mib), { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes 0-${mib - 1}/${10 * mib}` } })
    return Response.json({ ec: 200, data: { home: [], more: [] } })
  }
  for (const onRequest of [sourceHandler, handler]) {
    const plans = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/misc/plan') })
    assert.equal(plans.status, 200)
    assert.equal(plans.headers.get('Cache-Control'), 'no-store')
    assert.equal((await plans.json()).ec, 200)
    const cdkStatus = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/billing/order/query?cdk=test-key&eo_token=private') })
    assert.equal(cdkStatus.status, 200)
    assert.equal(calls.at(-1).url, 'https://mirrorchyan.com/api/billing/order/query?cdk=test-key')
    assert.equal(cdkStatus.headers.get('Cache-Control'), 'no-store')
    const previousCalls = calls.length
    const eligibility = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/resources/Test/latest?cdk=test-key&os=win&arch=x64&channel=stable&eo_token=private') })
    assert.equal(eligibility.status, 200)
    assert.equal(calls.length, previousCalls + 1, 'Eligibility checks must not follow download links')
    const forwarded = new URL(calls.at(-1).url)
    assert.deepEqual(Object.fromEntries(forwarded.searchParams), { cdk: 'test-key', os: 'win', arch: 'x64', channel: 'stable', user_agent: 'mirrorchyan-xianyu-cdk' })
    const blocked = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/admin/users') })
    assert.equal(blocked.status, 404)
    const crossSite = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/misc/plan', { headers: { Origin: 'https://other.example.com' } }) })
    assert.equal(crossSite.status, 403)
    const download = await onRequest({ request: new Request('https://desk.example.com/bridge/redeem', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rid: 'Test', cdk: 'testabcdefgh1234567890', bytes: mib }),
    }) })
    assert.equal(download.status, 200)
    assert.equal((await download.arrayBuffer()).byteLength, mib)
  }
  assert(calls.every(call => call.url.startsWith('https://mirrorchyan.com/')))
  console.log('EO Makers artifact checks passed (repository route + standalone upload route)')
} finally {
  globalThis.fetch = previousFetch
}
