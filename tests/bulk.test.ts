import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkInBulk, createPayment, preflightProject, queryPayment } from '../src/lib/mirror'
import { BulkMismatch, importedCount, orderKeys, parseBulk, splitPurchase } from '../src/lib/bulk'
import { cdkCount, findCdkOrders } from '../src/lib/cdks'
import { handleGateway } from '../src/edge/gateway'
import { telemetryBody } from '../src/edge/telemetry'
import { PLATFORM_ID } from '../src/lib/platform'
import type { Order } from '../src/types'

const plan = { title: '月卡', price: '6.9', alipay_id: 'ali', weixin_id: 'wx' }
const create = { custom_order_id: 'TEST', amount: 1380, buy_count: 2, title: '月卡' }
const invoice = { ...create, items: ['one', 'two'].map(cdk => ({
  cdk, expired_at: '2099-01-02 00:00:00', blocked: false, transferred: 0,
})) }
const order: Order = {
  id: 'TEST', amount: 1380, title: '月卡', createdAt: '2026-01-01', paidAt: '2026-01-01',
  payUrl: '', events: [], phase: 'paid',
  snapshot: { localOnly: true, xianyuUrl: '', cardId: 0, cardName: '', rid: 'Demo', os: '', arch: '',
    channel: 'stable', downloadMiB: 2, plan: 'monthly', kind: 'temporary', payment: 'alipay' },
  bulk: { count: 2, confirmedRid: 'Demo', items: parseBulk(invoice, 'TEST', 2) },
}
const payload = { custom_order_id: 'TEST', rid: 'Demo', confirm_rid: 'Demo' }
const route = '/bridge/mirror/api/billing/order/batch/check_in'

afterEach(() => vi.unstubAllGlobals())

describe('官方批量接口', () => {
  it('拆单不产生单张尾单', () => {
    expect(splitPurchase(401)).toEqual([200, 199, 2])
    expect(splitPurchase(1000)).toEqual([200, 200, 200, 200, 200])
    for (let n = 2; n <= 1000; n++) {
      const sizes = splitPurchase(n)
      expect(sizes.reduce((sum, x) => sum + x, 0)).toBe(n)
      expect(sizes.every(x => x >= 2 && x <= 200)).toBe(true)
    }
  })

  it.each(['alipay', 'weixin'] as const)('渠道 %s 带真实来源、数量并校验总金额', async payment => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    for (const data of [create, { ...create, buy_count: 1 }, { ...create, amount: 690 }, { ...create, buy_count: undefined }]) {
      fetcher.mockResolvedValueOnce(Response.json({ code: 0, data }))
      const result = createPayment(plan, payment, undefined, 2)
      if (data === create) await expect(result).resolves.toMatchObject(create)
      else await expect(result).rejects.toThrow('数量或金额')
    }
    const url = new URL(String(fetcher.mock.calls[0][0]), 'https://test.example')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      plan_id: payment === 'weixin' ? 'wx' : 'ali', source: PLATFORM_ID, buy_count: '2',
    })
    await expect(createPayment(plan, payment, undefined, 201)).rejects.toThrow('200')
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('预检项目列表区分大小写，未付款与已付款零发码分开处理', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    for (const response of [{ ec: 200, data: [{ resource: 'Demo' }] }, { ec: 200, data: [{ resource: 'Demo' }] },
      { code: 1 }, { code: 0, data: { ...invoice, items: [] } }, { code: 0, data: invoice }]) {
      fetcher.mockResolvedValueOnce(Response.json(response))
    }
    await preflightProject('Demo')
    await expect(preflightProject('demo')).rejects.toThrow('RID')
    expect(await queryPayment('TEST', undefined, 2)).toBeNull()
    expect(await queryPayment('TEST', undefined, 2)).toEqual({ items: [] })
    expect(await queryPayment('TEST', undefined, 2)).toEqual({ items: order.bulk!.items })
  })

  it('拦截订单不匹配、重复发码、异常数量与缺失状态', () => {
    for (const patch of [{ custom_order_id: 'other' }, { buy_count: 3 }, { items: [...invoice.items, invoice.items[0]] },
      { items: [invoice.items[0], invoice.items[0]] }, { items: [{ cdk: 'key' }] }]) {
      expect(() => parseBulk({ ...invoice, ...patch }, 'TEST', 2)).toThrow(BulkMismatch)
    }
  })

  it('保留不可用码的检索记录，按实际录入数量统计', () => {
    const saved = structuredClone(order)
    saved.importedAt = '2026-01-01'
    saved.bulk!.importedIndexes = [1]
    for (const changes of [{ blocked: true }, { transferred: true }, { expiresAt: '2001-01-01' }, { expiresAt: '?' }]) {
      saved.bulk!.items[0] = { ...order.bulk!.items[0], ...changes }
      expect(cdkCount([saved])).toBe(2)
      expect(importedCount(saved)).toBe(1)
      expect(orderKeys(saved)).toEqual(['two'])
      expect(findCdkOrders([saved], 'TEST', 'imported').map(x => x.cdk)).toEqual(['two'])
      expect(findCdkOrders([saved], 'one', 'unavailable')[0].importedAt).toBeUndefined()
    }
  })

  it('分成仅发送订单号和两次 RID，要求 HTTP、ec 与 completed 同时成功', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    fetcher.mockResolvedValueOnce(Response.json({ ec: 200, completed: true }))
    await checkInBulk(order)
    expect(fetcher.mock.calls[0][0]).toBe(route)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual(payload)
    for (const [status, body] of [[502, { ec: 200, completed: true }], [200, { ec: 200, completed: false }],
      [200, { ec: 409, msg: 'No eligible codes' }], [429, { ec: 429 }]] as const) {
      fetcher.mockResolvedValueOnce(Response.json(body, { status }))
      await expect(checkInBulk(order)).rejects.toThrow()
    }
  })

  it('网关只转发允许的字段，校验批量上限和 RID', async () => {
    const forward = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ec: 200 }))
    function gateway(path: string, body?: unknown) {
      return handleGateway(new Request('https://test.example' + path, body ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      } : {}), forward)
    }
    for (const invalid of ['1', '0', '201', '02', '2&buy_count=3']) {
      expect((await gateway('/bridge/mirror/api/billing/order/alipay/create?buy_count=' + invalid)).status).toBe(400)
    }
    expect((await gateway(route)).status).toBe(405)
    expect((await gateway(route, { ...payload, confirm_rid: 'demo' })).status).toBe(400)
    expect(forward).not.toHaveBeenCalled()
    expect((await gateway(route + '?eo_token=private', { ...payload, extra: 'private' })).ok).toBe(true)
    expect(forward.mock.calls[0][0]).toBe('https://mirrorchyan.com/api/billing/order/batch/check_in')
    expect(JSON.parse(String(forward.mock.calls[0][1]?.body))).toEqual(payload)
    expect((await gateway('/bridge/mirror/api/misc/project?extra=hidden')).ok).toBe(true)
    expect(String(forward.mock.calls[1][0])).not.toContain('hidden')
  })

  it('批量事件按张数和总价上报，过滤订单号和卡密', () => {
    const report = { visitorId: crypto.randomUUID(), plan: 'monthly', payment: 'weixin', amount: 1380, count: 2, ...payload, cdk: 'private' }
    for (const event of ['bulk_order_create', 'bulk_pay_success']) {
      expect(telemetryBody({ ...report, event })?.body.d).toEqual({
        plan_id: 'gametools_monthly', pay: 'wechatPay', source: PLATFORM_ID, client: PLATFORM_ID, count: 2, amount: 13.8,
      })
      expect(telemetryBody({ ...report, event, count: 201 })).toBeUndefined()
    }
  })
})
