import type { BulkItem, Order } from '../types'

export function splitPurchase(total: number): number[] {
  if (!Number.isInteger(total) || total < 1 || total > 1000) return []
  const counts: number[] = []
  while (total > 200) {
    const size = total === 201 ? 199 : 200
    counts.push(size)
    total -= size
  }
  return [...counts, total]
}

export function unavailable(item: BulkItem, now = Date.now()) {
  if (item.blocked) return '已停用'
  if (item.transferred) return '已转出'
  let time = item.expiresAt.trim().replace(' ', 'T')
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(time)) time += '+08:00'
  const expiry = Date.parse(time)
  if (!Number.isFinite(expiry)) return '到期时间未知'
  return expiry <= now ? '已过期' : ''
}

export function usableIndexes(order: Order) {
  return order.bulk?.items.flatMap((item, i) => unavailable(item) ? [] : [i]) ?? []
}

export function orderKeys(order: Order) {
  const bulk = order.bulk
  if (!bulk) return order.cdk ? [order.cdk] : []
  return usableIndexes(order).map(i => bulk.items[i].cdk)
}

export function importedCount(order: Order) {
  if (!order.importedAt) return 0
  return order.bulk ? order.bulk.importedIndexes?.length ?? 0 : 1
}

export class BulkMismatch extends Error {}

export function parseBulk(data: Record<string, unknown>, id: string, count: number): BulkItem[] {
  if (data.custom_order_id !== id || data.buy_count !== count || !Array.isArray(data.items) || data.items.length > count) {
    throw new BulkMismatch('批量订单号或发码数量不符，请核对官方订单')
  }
  const seen = new Set<string>()
  return data.items.map(item => {
    const cdk = typeof item?.cdk === 'string' ? item.cdk.trim() : ''
    if (!cdk || /[\r\n]/.test(cdk) || seen.has(cdk) || typeof item.blocked !== 'boolean'
      || !Number.isFinite(item.transferred) || typeof item.expired_at !== 'string') {
      throw new BulkMismatch('批量 CDK 重复或状态不完整，已暂停处理')
    }
    seen.add(cdk)
    return { cdk, expiresAt: item.expired_at, blocked: item.blocked, transferred: item.transferred < 0 }
  })
}
