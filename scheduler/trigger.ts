const day = 86_400_000
const offset = 8 * 3600_000

export interface Sale {
  order_no: string
  created_at: string
  placed_at?: string
  auto_delivered?: boolean
  delivery_card_sent?: boolean
  delivery_card_id?: number
}

export function midnight(now: number) {
  return Math.floor((now + offset) / day) * day - offset
}

export function dailySchedule(sales: Sale[], ids: number[], now: number) {
  const end = midnight(now)
  const start = end - 14 * day
  const seen = new Set<string>()
  const rates = Array<number>(24).fill(0)
  const counts = Array<number>(24).fill(0)
  for (const sale of sales) {
    if (!sale.order_no || seen.has(sale.order_no) || !sale.auto_delivered || !sale.delivery_card_sent ||
        !ids.includes(Number(sale.delivery_card_id))) continue
    // The server stores created_at in UTC and placed_at in local time.
    const stamp = sale.placed_at || sale.created_at
    const iso = stamp.replace(' ', 'T')
    const time = Date.parse(iso + (/(Z|[+-]\d\d:\d\d)$/i.test(iso) ? '' : sale.placed_at ? '+08:00' : 'Z'))
    if (!(time >= start && time < end)) continue
    seen.add(sale.order_no)
    const hour = new Date(time + offset).getUTCHours()
    counts[hour]++
    const sameWeekday = Math.floor((time - start) / day) % 7 === 0
    // Half the estimate comes from all 14 days and half from the two matching weekdays.
    rates[hour] += 1 + (sameWeekday ? 7 : 0)
  }
  const minutes = rates.map((n, i) => {
    const rate = (3 * n + rates[(i + 23) % 24] + rates[(i + 1) % 24]) / (5 * 28)
    return rate >= 2 ? 1 : rate >= 1.5 ? 3 : rate >= 1 ? 5 : rate >= 0.5 ? 10 : rate >= 0.2 ? 15 : 30
  })
  return { start, end, orders: seen.size, counts, minutes }
}

export function slot(minutes: number[], now: number) {
  const interval = minutes[new Date(now + offset).getUTCHours()]
  const period = interval * 60_000
  return { interval, nextAt: (Math.floor(now / period) + 1) * period }
}

// Each request waits for the preceding scan. No concurrent scans or catch-up storms.
export function startTrigger(url: string) {
  async function tick() {
    const start = Date.now()
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'X-Stock-Trigger': 'schedule' },
        signal: AbortSignal.timeout(330_000), redirect: 'error' })
      await res.body?.cancel()
      if (!res.ok) console.warn(new Date().toISOString(), 'trigger', res.status)
    } catch { console.error(new Date().toISOString(), '整理接口连接失败') }
    setTimeout(tick, Math.max(100, 3000 - (Date.now() - start)))
  }
  void tick()
}
