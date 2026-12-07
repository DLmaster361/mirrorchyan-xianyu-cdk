import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPayment } from '../src/lib/mirror'
import { PLATFORM_ID } from '../src/lib/platform'

const plan = { title: '月卡', price: '6.9', alipay_id: 'alipay_gametools_monthly', weixin_id: 'weixin_gametools_monthly' }
afterEach(() => { vi.unstubAllGlobals() })

describe('官方支付调用协议', () => {
  it('支付宝使用套餐的 alipay_id，并接收仅有 html 的真实返回结构', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 0, data: {
      custom_order_id: 'ALN-TEST', amount: 690, title: '月卡', expiry_time: 123,
      html: '<input name="qrCode" type="hidden" value="https://qr.alipay.com/TEST-UNPAID" id="J_qrCode"/>',
    } }))
    vi.stubGlobal('fetch', fetcher)
    const result = await createPayment(plan, 'alipay')
    const url = new URL(String(fetcher.mock.calls[0][0]), 'https://test.example')
    expect(url.pathname).toBe('/bridge/mirror/api/billing/order/alipay/create')
    expect(url.searchParams.get('plan_id')).toBe(plan.alipay_id)
    expect(url.searchParams.get('source')).toBe(PLATFORM_ID)
    expect(result.pay_url).toBe('https://qr.alipay.com/TEST-UNPAID')
    expect(result.custom_order_id).toBe('ALN-TEST')
  })
  it('微信使用 weixin_id，保留原始 weixin:// 链接', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 0, data: {
      custom_order_id: 'WX-TEST', amount: 690, title: '月卡', pay_url: 'weixin://wxpay/bizpayurl?pr=TEST-UNPAID',
    } }))
    vi.stubGlobal('fetch', fetcher)
    const result = await createPayment(plan, 'weixin')
    const url = new URL(String(fetcher.mock.calls[0][0]), 'https://test.example')
    expect(url.pathname).toBe('/bridge/mirror/api/billing/order/weixin/create')
    expect(url.searchParams.get('plan_id')).toBe(plan.weixin_id)
    expect(url.searchParams.get('source')).toBe(PLATFORM_ID)
    expect(result.pay_url).toBe('weixin://wxpay/bizpayurl?pr=TEST-UNPAID')
  })
})
