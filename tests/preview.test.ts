import { afterEach, describe, expect, it, vi } from 'vitest'
import { nonJsonError, previewRequestUrl } from '../src/lib/preview'
import { requestJson } from '../src/lib/http'
import { redeem } from '../src/lib/mirror'
import type { Order } from '../src/types'

function previewPage() {
  vi.stubGlobal('window', { location: { href: 'https://desk.edgeone.run/?eo_token=preview-secret&eo_time=12345&unrelated=ignored' } })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('Makers 预览鉴权', () => {
  it('预览参数仅附加到本站 bridge，保留业务参数', () => {
    previewPage()
    const result = new URL(previewRequestUrl('/bridge/mirror/api/billing/order/query?custom_order_id=abc'))
    expect(result.origin).toBe('https://desk.edgeone.run')
    expect(result.searchParams.get('custom_order_id')).toBe('abc')
    expect(result.searchParams.get('eo_token')).toBe('preview-secret')
    expect(result.searchParams.get('eo_time')).toBe('12345')
    expect(result.searchParams.has('unrelated')).toBe(false)
  })
  it('不把预览凭据发给闲鱼、Mirror 酱或其他来源', () => {
    previewPage()
    for (const url of [
      'https://xianyu.example.com/api/v1/cards/',
      'https://mirrorchyan.com/api/misc/plan',
      'https://other.edgeone.run/bridge/redeem',
      '//attacker.example/bridge/redeem',
      '/api/v1/cards/',
    ]) expect(previewRequestUrl(url)).toBe(url)
  })
  it('正常自定义域名、缺失预览参数时不改写请求', () => {
    for (const href of ['https://desk.example.com/', 'https://desk.example.com/?eo_token=partial']) {
      vi.stubGlobal('window', { location: { href } })
      expect(previewRequestUrl('/bridge/mirror/api/misc/plan')).toBe('/bridge/mirror/api/misc/plan')
    }
  })
  it('JSON 请求允许携带同源 Cookie，继续禁止跨源 Cookie', async () => {
    previewPage()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ec: 200 }))
    vi.stubGlobal('fetch', fetcher)
    await requestJson('/bridge/mirror/api/misc/plan')
    expect(fetcher.mock.calls[0][0]).toContain('eo_token=preview-secret')
    expect(fetcher.mock.calls[0][1]?.credentials).toBe('same-origin')
    await requestJson('https://xianyu.example.com/api/v1/cards/')
    expect(fetcher.mock.calls[1][0]).toBe('https://xianyu.example.com/api/v1/cards/')
    expect(fetcher.mock.calls[1][1]?.credentials).toBe('same-origin')
    expect(fetcher.mock.calls[1][1]?.referrerPolicy).toBe('no-referrer')
  })
  it('预览 HTML 401 明确显示平台鉴权失败，不泄露预览令牌', async () => {
    previewPage()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Authorization Required</html>', { status: 401 })))
    await expect(requestJson('/bridge/mirror/api/misc/plan')).rejects.toThrow('EO Makers 访问鉴权失败')
    expect(nonJsonError('/bridge/redeem?eo_token=private', 401)).not.toContain('private')
    expect(nonJsonError('https://xianyu.example.com/api/v1/cards/', 401)).toContain('闲鱼接口')
  })
  it('首次下载请求同样保留同源预览鉴权', async () => {
    previewPage()
    const size = 1024 * 1024
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(size), { headers: { 'X-Mirror-Target-Bytes': String(size) } }))
    vi.stubGlobal('fetch', fetcher)
    const order = { cdk: 'test-cdk', snapshot: { rid: 'Test', os: 'win', arch: 'x64', channel: 'stable', downloadMiB: 1 } } as Order
    expect(await redeem(order, new AbortController().signal, () => {})).toBe(size)
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('eo_token')).toBe('preview-secret')
    expect(fetcher.mock.calls[0][1]?.credentials).toBe('same-origin')
    expect(String(fetcher.mock.calls[0][1]?.body)).not.toContain('preview-secret')
  })
  it('浏览器下载网络异常提示继续同一订单，不再显示裸 network error', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network error')))
    const order = { cdk: 'test-cdk', snapshot: { rid: 'Test', os: '', arch: '', channel: 'stable', downloadMiB: 1 } } as Order
    await expect(redeem(order, new AbortController().signal, () => {})).rejects.toThrow('无需重新付款')
  })
})
