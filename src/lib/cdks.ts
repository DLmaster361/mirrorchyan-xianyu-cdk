import { KIND_LABELS, PLAN_LABELS } from '../types'
import type { Order } from '../types'

export type CdkFilter = 'all' | 'local' | 'imported' | 'uncertain' | 'pending'

export function isComplete(order: Order): boolean {
  return !!(order.completedAt || order.importedAt)
}

export function cdkStatus(order: Order): Exclude<CdkFilter, 'all'> {
  if (order.importedAt) return 'imported'
  if (order.importIssue === 'uncertain') return 'uncertain'
  return isComplete(order) ? 'local' : 'pending'
}

export const CDK_STATUS_LABELS: Record<Exclude<CdkFilter, 'all'>, string> = {
  local: '仅保存在本地', imported: '已录入闲鱼', uncertain: '录入未确认', pending: '处理中',
}

export function findCdkOrders(orders: Order[], search = '', filter: CdkFilter = 'all'): Order[] {
  const query = search.trim().toLocaleLowerCase()
  return orders.filter(order => {
    if (!order.cdk || (filter !== 'all' && cdkStatus(order) !== filter)) return false
    const values = [order.cdk, order.id, order.snapshot.rid, order.snapshot.cardName,
      PLAN_LABELS[order.snapshot.plan], KIND_LABELS[order.snapshot.kind]]
    return !query || values.some(value => value.toLocaleLowerCase().includes(query))
  })
}
