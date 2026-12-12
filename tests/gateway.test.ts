import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowedMirrorPath, handleGateway, validateDownloadUrl } from '../src/edge/gateway'
import { MIB } from '../src/types'

const request = (overrides = {}) => new Request('https://desk.example.com/bridge/redeem', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://desk.example.com' },
  body: JSON.stringify({ rid: 'Test', cdk: 'abcdefghijklmnopqrstuvwx', bytes: MIB, ...overrides }),
})

afterEach(() => { vi.unstubAllGlobals() })

function makeFetcher(options: { ignoreRange?: boolean; short?: boolean; redirect?: string; html?: boolean; url?: string; filesize?: number } = {}) {
  let cancelled = false
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
    const url = String(input)
    if (url.includes('/latest?')) return Response.json({ code: 0, data: { url: options.url || 'https://mirrorchyan.com/api/resources/download/signed-key', filesize: options.filesize || 10 * MIB } })
    if (options.redirect && url.includes('signed-key')) return new Response(null, { status: 302, headers: { Location: options.redirect } })
    if (options.html) return new Response('<html>error</html>', { headers: { 'Content-Type': 'text/html' } })
    if (options.short) return new Response(new Uint8Array(512))
    let produced = 0
    const stream = new ReadableStream({
      pull(controller) { produced++; controller.enqueue(new Uint8Array(256 * 1024).fill(7)); if (produced === 40) controller.close() },
      cancel() { cancelled = true },
    })
    return new Response(stream, { status: options.ignoreRange ? 200 : 206, headers: { 'Content-Type': 'application/octet-stream', ...(options.ignoreRange ? {} : { 'Content-Range': `bytes 0-${MIB - 1}/${10 * MIB}` }) } })
  })
  return { fetcher, get cancelled() { return cancelled } }
}

describe('受限官方接口网关', () => {
  it('不开放任意代理目标或管理接口', () => {
    expect(allowedMirrorPath('/api/misc/plan/gametools_monthly')).toBe(true)
    expect(allowedMirrorPath('/api/billing/order/weixin/create')).toBe(true)
    expect(allowedMirrorPath('/api/admin/users')).toBe(false)
    expect(allowedMirrorPath('/api/resources/../../internal/latest')).toBe(false)
    expect(allowedMirrorPath('/api/resources/download/key')).toBe(false)
  })
  it('拒绝跨站调用', async () => {
    const response = await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/misc/plan', { headers: { Origin: 'https://attacker.example' } }))
    expect(response.status).toBe(403)
  })
  it('只向官方发送白名单参数，不传用户令牌与 Cookie', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ec: 200, data: {} }))
    await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/billing/order/query?custom_order_id=abc&url=https://evil.example&cdk=secret', { headers: { Authorization: 'Bearer secret', Cookie: 'session=secret' } }), fetcher)
    expect(String(fetcher.mock.calls[0][0])).toBe('https://mirrorchyan.com/api/billing/order/query?custom_order_id=abc')
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ Accept: 'application/json' })
  })
  it('CDK 状态查询仅转发卡密参数，保留禁止缓存', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ec: 200, code: 0, data: {} }))
    const response = await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/billing/order/query?cdk=test-key&eo_token=secret&url=https://evil.example'), fetcher)
    expect(String(fetcher.mock.calls[0][0])).toBe('https://mirrorchyan.com/api/billing/order/query?cdk=test-key')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })
  it('更新查询传递 CDK 与平台，保留官方次数耗尽错误且不下载', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 7003, msg: 'quota exhausted' }, { status: 403 }))
    const response = await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/resources/Test/latest?cdk=test-key&os=win&arch=x64&channel=stable&user_agent=spoof&eo_token=private'), fetcher)
    const url = new URL(String(fetcher.mock.calls[0][0]))
    expect(Object.fromEntries(url.searchParams)).toEqual({ cdk: 'test-key', os: 'win', arch: 'x64', channel: 'stable', user_agent: 'mirrorchyan-xianyu-cdk' })
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe(7003)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('拒绝 1–5 MiB 之外的首次下载长度', async () => {
    const fetcher = vi.fn<typeof fetch>()
    for (const bytes of [0, MIB - 1, 5 * MIB + 1, 1.2]) {
      expect((await handleGateway(request({ bytes }), fetcher)).status).toBe(400)
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('拒绝私网与伪装域名下载', () => {
    for (const url of ['http://mirrorchyan.com/file', 'https://127.0.0.1/file', 'https://169.254.169.254/file', 'https://mirrorchyan.com.evil.example/file', 'https://user:pass@mirrorchyan.com/file']) {
      expect(() => validateDownloadUrl(url)).toThrow()
    }
    expect(validateDownloadUrl('https://download.mirrorchyan.com/file').hostname).toBe('download.mirrorchyan.com')
  })
  it('每一跳重定向都验证目的域名', async () => {
    const mock = makeFetcher({ redirect: 'https://127.0.0.1/private' })
    const response = await handleGateway(request(), mock.fetcher)
    expect(response.status).toBe(502)
    expect(mock.fetcher).toHaveBeenCalledTimes(2)
  })
  it('发送 Range，精确返回目标长度，并取消剩余上游数据', async () => {
    const mock = makeFetcher()
    const response = await handleGateway(request(), mock.fetcher)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Mirror-Target-Bytes')).toBe(String(MIB))
    expect((await response.arrayBuffer()).byteLength).toBe(MIB)
    expect(mock.fetcher.mock.calls[1][1]?.headers).toEqual({ Range: `bytes=0-${MIB - 1}`, 'Accept-Encoding': 'identity' })
    expect(mock.cancelled).toBe(true)
  })
  it('上游忽略 Range 时仍限制输出长度', async () => {
    const mock = makeFetcher({ ignoreRange: true })
    const response = await handleGateway(request(), mock.fetcher)
    expect((await response.arrayBuffer()).byteLength).toBe(MIB)
    expect(mock.cancelled).toBe(true)
  })
  it('上游提前结束时使下载失败，不能误判成功', async () => {
    const response = await handleGateway(request(), makeFetcher({ short: true }).fetcher)
    expect(response.status).toBe(502)
    const failure = await response.json()
    expect(failure.stage).toBe('download_read')
    expect(failure.message).toContain('提前结束')
  })
  it('不会把 HTML 错误页当作资源数据', async () => {
    const response = await handleGateway(request(), makeFetcher({ html: true }).fetcher)
    expect(response.status).toBe(502)
  })
  it('资源小于 1 MiB 时拒绝核销流程', async () => {
    const mock = makeFetcher({ filesize: 1024 })
    expect((await handleGateway(request(), mock.fetcher)).status).toBe(422)
    expect(mock.fetcher).toHaveBeenCalledTimes(1)
  })
  it('错误信息不回显 CDK 或签名链接', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('secret-cdk https://signed.example/private'))
    const response = await handleGateway(request(), fetcher)
    expect(await response.text()).not.toContain('secret-cdk')
  })
  it('本站预览凭据不会转发到官方接口', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ec: 200, data: {} }))
    await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/misc/plan?eo_token=secret&eo_time=123', { headers: { Cookie: 'preview=secret' } }), fetcher)
    expect(String(fetcher.mock.calls[0][0])).not.toContain('secret')
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ Accept: 'application/json' })
  })
  it('官方非 JSON 401 与 Makers 平台 HTML 401 可区分', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Unauthorized</html>', { status: 401, headers: { 'Content-Type': 'text/html' } }))
    const response = await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/misc/plan'), fetcher)
    expect(response.status).toBe(401)
    expect((await response.json()).message).toContain('Mirror 酱官方接口')
  })
  it('没有 AbortSignal.timeout 时仍转发接口并设置 EO 超时', async () => {
    vi.stubGlobal('AbortSignal', undefined)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ec: 200, data: {} }))
    const response = await handleGateway(new Request('https://desk.example.com/bridge/mirror/api/misc/plan'), fetcher)
    expect(response.status).toBe(200)
    expect(fetcher.mock.calls[0][1]).toMatchObject({ eo: { timeoutSetting: { connectTimeout: 10_000, readTimeout: 20_000 } } })
  })
  it('没有 AbortController 时仍能完成受限下载', async () => {
    const incoming = request()
    vi.stubGlobal('AbortController', undefined)
    const mock = makeFetcher()
    const response = await handleGateway(incoming, mock.fetcher)
    expect((await response.arrayBuffer()).byteLength).toBe(MIB)
    expect(mock.cancelled).toBe(true)
  })
  it('EO 禁止直接构造 ReadableStream 时仍能返回完整目标字节', async () => {
    const metadata = Response.json({ code: 0, data: { url: 'https://mirrorchyan.com/api/resources/download/ready', filesize: 10 * MIB } })
    const content = new Response(new Uint8Array(MIB), { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes 0-${MIB - 1}/${10 * MIB}` } })
    const incoming = request()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(metadata).mockResolvedValueOnce(content)
    const NativeResponse = Response
    const NativeStream = ReadableStream
    const RestrictedStream = class { constructor() { throw new Error('ReadableStream construction is not supported in EO') } }
    vi.stubGlobal('Response', class extends NativeResponse {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        const previous = globalThis.ReadableStream
        Object.assign(globalThis, { ReadableStream: NativeStream })
        try { super(body, init) }
        finally { Object.assign(globalThis, { ReadableStream: previous }) }
      }
    })
    vi.stubGlobal('ReadableStream', RestrictedStream)
    const response = await handleGateway(incoming, fetcher)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Length')).toBe(String(MIB))
    expect((await response.arrayBuffer()).byteLength).toBe(MIB)
  })
  it('最多缓冲 5 MiB，上游忽略 Range 也停止读取余量', async () => {
    const mock = makeFetcher({ ignoreRange: true })
    const response = await handleGateway(request({ bytes: 5 * MIB }), mock.fetcher)
    expect(response.status).toBe(200)
    expect((await response.arrayBuffer()).byteLength).toBe(5 * MIB)
    expect(mock.cancelled).toBe(true)
  })
  it('区分资源查询、下载连接、数据读取三个错误阶段', async () => {
    const metadata = () => Response.json({ code: 0, data: { url: 'https://mirrorchyan.com/api/resources/download/signed', filesize: 10 * MIB } })
    const queryFailed = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network error'))
    expect((await (await handleGateway(request(), queryFailed)).json()).stage).toBe('resource_query')
    const connectFailed = vi.fn<typeof fetch>().mockResolvedValueOnce(metadata()).mockRejectedValue(new TypeError('network error'))
    expect((await (await handleGateway(request(), connectFailed)).json()).stage).toBe('download_request')
    const readFailed = vi.fn<typeof fetch>().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new Error('upstream disconnected')) } }), { headers: { 'Content-Type': 'application/octet-stream' } }))
    const failure = await handleGateway(request(), readFailed)
    expect(failure.status).toBe(502)
    const detail = await failure.json()
    expect(detail.stage).toBe('download_read')
    expect(detail.message).not.toContain('超时')
  })
  it('官方拒绝资源请求时保留业务码并隐藏 CDK 和签名链接', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 7002, msg: 'KEY_INVALID abcdefghijklmnopqrstuvwx https://signed.example/token' }))
    const response = await handleGateway(request(), fetcher)
    const failure = await response.json()
    expect(response.status).toBe(422)
    expect(failure.stage).toBe('resource_query')
    expect(failure.message).toContain('7002')
    expect(failure.message).not.toMatch(/abcdefghijklmnopqrstuvwx|signed.example/)
  })
  it('读取 EO 返回的 ArrayBuffer 数据块', async () => {
    const payload = new Uint8Array(MIB).fill(0x5a)
    const reader = { read: vi.fn().mockResolvedValueOnce({ done: false, value: payload.buffer }), cancel: vi.fn().mockResolvedValue('closed') }
    const download = { ok: true, status: 206, headers: new Headers({ 'Content-Type': 'application/zip', 'Content-Length': String(MIB), 'Content-Range': `bytes 0-${MIB - 1}/${10 * MIB}` }), body: { getReader: () => reader } } as unknown as Response
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: { url: 'https://mirrorchyan.com/api/resources/download/array-buffer', filesize: 10 * MIB } })).mockResolvedValueOnce(download)
    const response = await handleGateway(request(), fetcher)
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(payload)
  })
  it.each(['throws', 'string', 'rejects'])('达到目标后取消读取返回 %s 时不覆盖成功结果', async mode => {
    const payload = new Uint8Array(MIB).fill(0x50)
    const cancel = vi.fn().mockImplementation(() => {
      if (mode === 'throws') throw new Error('stream already closed')
      if (mode === 'rejects') return Promise.reject(new Error('stream closed'))
      return 'closed'
    })
    const reader = { read: vi.fn().mockResolvedValueOnce({ done: false, value: payload.buffer }), cancel }
    const responseBody = { ok: true, status: 206, headers: new Headers({ 'Content-Type': 'application/zip', 'Content-Range': `bytes 0-${MIB - 1}/${10 * MIB}` }), body: { getReader: () => reader } } as unknown as Response
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: { url: 'https://mirrorchyan.com/api/resources/download/close-test', filesize: 10 * MIB } })).mockResolvedValueOnce(responseBody)
    const response = await handleGateway(request(), fetcher)
    expect(response.status).toBe(200)
    expect((await response.arrayBuffer()).byteLength).toBe(MIB)
    expect(cancel).toHaveBeenCalledTimes(1)
  })
})
