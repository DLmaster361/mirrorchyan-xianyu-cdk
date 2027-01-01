import { KIND_LABELS, PLAN_LABELS } from '../types'
import { unavailable } from './bulk'
import type { Order } from '../types'

export type CdkFilter = 'all' | 'local' | 'imported' | 'uncertain' | 'pending' | 'unavailable'

interface CdkRow extends Order {
  rowKey?: string
  unavailableReason?: string
}

export function cdkCount(orders: Order[]) {
  return orders.reduce((sum, order) => sum + (order.bulk?.items.length ?? (order.cdk ? 1 : 0)), 0)
}

export function isComplete(order: Order): boolean {
  return !!(order.completedAt || order.importedAt)
}

export function cdkStatus(order: CdkRow): Exclude<CdkFilter, 'all'> {
  if (order.unavailableReason) return 'unavailable'
  if (order.importedAt) return 'imported'
  if (order.importIssue === 'uncertain') return 'uncertain'
  return isComplete(order) ? 'local' : 'pending'
}

export const CDK_STATUS_LABELS: Record<Exclude<CdkFilter, 'all'>, string> = {
  local: '仅保存在本地', imported: '已录入闲鱼', uncertain: '录入未确认', pending: '处理中', unavailable: '不可用',
}

export function findCdkOrders(orders: Order[], search = '', filter: CdkFilter = 'all'): CdkRow[] {
  const query = search.trim().toLocaleLowerCase()
  return orders.flatMap<CdkRow>(order => {
    const bulk = order.bulk
    if (!bulk) return order.cdk ? [order] : []
    return bulk.items.map((item, index) => ({
      ...order, rowKey: order.id + ':' + index, cdk: item.cdk, expiresAt: item.expiresAt,
      importedAt: bulk.importedIndexes?.includes(index) ? order.importedAt : undefined,
      unavailableReason: unavailable(item),
    }))
  }).filter(order => {
    if (!order.cdk || (filter !== 'all' && cdkStatus(order) !== filter)) return false
    const values = [order.cdk, order.id, order.snapshot.rid, order.snapshot.cardName,
      PLAN_LABELS[order.snapshot.plan], KIND_LABELS[order.snapshot.kind]]
    return !query || values.some(value => value.toLocaleLowerCase().includes(query))
  })
}
