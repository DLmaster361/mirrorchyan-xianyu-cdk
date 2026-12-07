import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleGateway } from '../src/edge/gateway'
import { trackOrder } from '../src/lib/telemetry'
import { PLATFORM_ID } from '../src/lib/platform'
import { telemetryBody } from '../src/edge/telemetry'
import type { Order } from '../src/types'

const event = { event: 'order_create', visitorId: '12345678-1234-1234-1234-123456789abc', plan: 'monthly', payment: 'alipay', amount: 690 }
afterEach(() => { vi.unstubAllGlobals() })

describe('如实上报平台来源', () => {
  it('只上报官方已存在的真实事件与安全字段，不传 CDK、JWT 或私人地址', () => {
    const result = telemetryBody({ ...event, cdk: 'secret-cdk', jwt: 'secret-jwt', xianyuUrl: 'http://private.local', source: 'fake-official' })!
    const data = JSON.stringify(result.body)
    expect(data).toContain(PLATFORM_ID)
    expect(data).not.toMatch(/secret-cdk|secret-jwt|private.local|fake-official/)
    expect(result.body).toMatchObject({ k: 'ev', n: 'order_create', d: { source: PLATFORM_ID, client: PLATFORM_ID, renew: false, pay: 'alipay' } })
    expect(telemetryBody({ ...event, event: 'unknown' })).toBeUndefined()
  })
  it('付款成功事件的金额换算为元，微信名称与官方前端一致', () => {
    expect(telemetryBody({ ...event, event: 'pay_success', payment: 'weixin' })?.body).toMatchObject({ d: { amount: 6.9, pay: 'wechatPay' } })
  })
  it('网关固定转发到 /m/e，只发送本平台匿名访客 Cookie', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    const response = await handleGateway(new Request('https://desk.example/bridge/telemetry?eo_token=private-preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'eo_token=private-preview', Authorization: 'Bearer private-jwt' },
      body: JSON.stringify(event),
    }), fetcher)
    expect(response.status).toBe(204)
    expect(fetcher.mock.calls[0][0]).toBe('https://mirrorchyan.com/m/e')
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json', Cookie: `mc_vid=${event.visitorId}`, 'User-Agent': `${PLATFORM_ID}/0.1.0` })
    expect(String(fetcher.mock.calls[0][1]?.body)).not.toMatch(/private-preview|private-jwt/)
  })
  it('遥测失败不抛异常、不影响下单流程', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')))
    const order = { amount: 690, snapshot: { plan: 'monthly', payment: 'alipay' } } as Order
    expect(await trackOrder('order_create', order)).toBe(false)
  })
  it('下单与资源查询强制使用自身来源，不伪装官方客户端', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 0, data: {} }))
    await handleGateway(new Request('https://desk.example/bridge/mirror/api/billing/order/alipay/create?plan_id=test&source=fake'), fetcher)
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('source')).toBe(PLATFORM_ID)
    await handleGateway(new Request('https://desk.example/bridge/mirror/api/resources/AnyRID/latest?user_agent=mirrorchyan_web'), fetcher)
    expect(new URL(String(fetcher.mock.calls[1][0])).searchParams.get('user_agent')).toBe(PLATFORM_ID)
  })
})
