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
    await expect(response.arrayBuffer()).rejects.toThrow()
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
})
