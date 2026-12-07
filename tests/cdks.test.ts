import { describe, expect, it } from 'vitest'
import { CDK_STATUS_LABELS, cdkStatus, findCdkOrders, isComplete } from '../src/lib/cdks'
import type { Order } from '../src/types'

const base: Order = {
  id: 'order-local', cdk: 'LOCAL-ABC123', title: '月卡', createdAt: '2026-12-07T00:00:00Z', amount: 6.9, payUrl: '', phase: 'done',
  snapshot: { localOnly: true, xianyuUrl: '', cardId: 0, cardName: '', rid: 'ExampleRID', os: '', arch: '', channel: 'stable', downloadMiB: 2, plan: 'monthly', kind: 'temporary', payment: 'alipay' },
  events: [], completedAt: '2026-12-07T00:01:00Z',
}

describe('本地 CDK 查询', () => {
  const orders: Order[] = [
    base,
    { ...base, id: 'order-imported', cdk: 'IMPORTED-123', completedAt: undefined, importedAt: base.completedAt, snapshot: { ...base.snapshot, cardName: '目标库存', localOnly: false } },
    { ...base, id: 'order-uncertain', cdk: 'UNCERTAIN-123', importIssue: 'uncertain' },
    { ...base, id: 'order-pending', cdk: 'PENDING-123', completedAt: undefined, phase: 'error' },
    { ...base, id: 'order-unpaid', cdk: undefined, completedAt: undefined, phase: 'waiting' },
  ]

  it('只返回已获得的 CDK，保留原始订单顺序', () => {
    expect(findCdkOrders(orders).map(order => order.id)).toEqual(['order-local', 'order-imported', 'order-uncertain', 'order-pending'])
  })

  it('支持 CDK、订单号、RID、套餐及目标卡券名，不区分大小写', () => {
    expect(findCdkOrders(orders, ' local-abc ')).toHaveLength(1)
    expect(findCdkOrders(orders, 'ORDER-IMPORTED')).toHaveLength(1)
    expect(findCdkOrders(orders, 'examplerid')).toHaveLength(4)
    expect(findCdkOrders(orders, '月卡')).toHaveLength(4)
    expect(findCdkOrders(orders, '目标库存')).toHaveLength(1)
  })

  it('录入状态分别筛选，不把未确认记录当作本地未录入', () => {
    for (const state of ['local', 'imported', 'uncertain', 'pending'] as const) {
      const found = findCdkOrders(orders, '', state)
      expect(found).toHaveLength(1)
      expect(cdkStatus(found[0])).toBe(state)
      expect(CDK_STATUS_LABELS[state]).toBeTruthy()
    }
    expect(findCdkOrders(orders, '不存在', 'local')).toHaveLength(0)
  })

  it('兼容旧版本只有 importedAt 的已完成订单', () => {
    expect(isComplete(orders[1])).toBe(true)
    expect(cdkStatus(orders[1])).toBe('imported')
    expect(isComplete(orders[3])).toBe(false)
  })
})
