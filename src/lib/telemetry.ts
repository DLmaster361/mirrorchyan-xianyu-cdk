import type { Order } from '../types'
import { previewRequestUrl } from './preview'

export type OrderEvent = 'order_create' | 'pay_success' | 'bulk_order_create' | 'bulk_pay_success'
let visitorId: string | undefined

export async function trackOrder(event: OrderEvent, order: Order): Promise<boolean> {
  try {
    visitorId ??= crypto.randomUUID()
    const response = await fetch(previewRequestUrl('/bridge/telemetry'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, visitorId, plan: order.snapshot.plan, payment: order.snapshot.payment, amount: order.amount, count: order.bulk?.count }),
      credentials: 'same-origin', referrerPolicy: 'no-referrer', keepalive: true,
      signal: AbortSignal.timeout(5000),
    })
    return response.ok
  } catch { return false }
}
