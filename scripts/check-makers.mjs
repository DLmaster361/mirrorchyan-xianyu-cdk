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
    const payment = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/billing/order/query?custom_order_id=test-order&eo_token=private') })
    assert.equal(payment.status, 200)
    assert.equal(calls.at(-1).url, 'https://mirrorchyan.com/api/billing/order/query?custom_order_id=test-order')
    const bulk = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/billing/order/weixin/create?plan_id=plan&buy_count=2') })
    assert.equal(bulk.status, 200)
    assert.equal(new URL(calls.at(-1).url).searchParams.get('buy_count'), '2')
    const data = { custom_order_id: 'test-order', rid: 'Test', confirm_rid: 'Test' }
    const attribution = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/billing/order/batch/check_in', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }) })
    assert.equal(attribution.status, 200)
    assert.equal(calls.at(-1).url, 'https://mirrorchyan.com/api/billing/order/batch/check_in')
    assert.equal(calls.at(-1).init.method, 'POST')
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), data)
    const preflight = await onRequest({ request: new Request('https://desk.example.com/bridge/mirror/api/resources/Test/latest?os=win&arch=x64&channel=stable&eo_token=private') })
    assert.equal(preflight.status, 200)
    const forwarded = new URL(calls.at(-1).url)
    assert.deepEqual(Object.fromEntries(forwarded.searchParams), { os: 'win', arch: 'x64', channel: 'stable', user_agent: 'mirrorchyan-xianyu-cdk' })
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
