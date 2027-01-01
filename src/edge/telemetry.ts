import { PLATFORM_ID, PLATFORM_TITLE } from '../lib/platform.ts'

export function telemetryBody(input: unknown): { visitorId: string; body: Record<string, unknown> } | undefined {
  if (!input || typeof input !== 'object') return
  const value = input as Record<string, unknown>
  const bulk = value.event === 'bulk_order_create' || value.event === 'bulk_pay_success'
  if (bulk && (typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 2 || value.count > 200)) return
  if ((!bulk && value.event !== 'order_create' && value.event !== 'pay_success')
    || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(String(value.visitorId))
    || !['monthly', 'quarterly', 'annual'].includes(String(value.plan))
    || !['alipay', 'weixin'].includes(String(value.payment))
    || typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount < 0 || value.amount > 100_000_000) return
  const data: Record<string, string | number | boolean> = {
    plan_id: `gametools_${value.plan}`, pay: value.payment === 'weixin' ? 'wechatPay' : 'alipay',
    source: PLATFORM_ID, client: PLATFORM_ID,
  }
  if (bulk) data.count = Number(value.count)
  else data.renew = false
  if (bulk || value.event === 'pay_success') data.amount = value.amount / 100
  return {
    visitorId: String(value.visitorId),
    body: { k: 'ev', n: value.event, u: `/?source=${PLATFORM_ID}`, t: PLATFORM_TITLE, r: '', s: '', l: '', d: data },
  }
}
