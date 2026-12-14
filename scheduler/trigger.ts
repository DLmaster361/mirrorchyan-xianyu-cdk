const minute = 60_000

export function validateSchedule(value: unknown): number[][] {
  if (!Array.isArray(value) || value.length !== 7 || value.some(day =>
    !Array.isArray(day) || day.length !== 24 || day.some(n => ![1, 3, 5, 10, 15, 30].includes(n)))) {
    throw new Error('时段表必须为周一至周日每天 24 个有效间隔')
  }
  return value
}

export function slot(table: number[][], now: number) {
  const local = new Date(now + 8 * 3600_000)
  const interval = table[(local.getUTCDay() + 6) % 7][local.getUTCHours()]
  // All supported intervals divide an hour. Always reevaluate at the hour boundary.
  const period = interval * minute
  return { interval, nextAt: (Math.floor(now / period) + 1) * period }
}

export function startTrigger(table: number[][], url: string, lastStart = 0) {
  const state = { nextAt: lastStart ? slot(table, lastStart).nextAt : 0 }
  function tick() {
    const now = Date.now()
    if (now < state.nextAt) {
      setTimeout(tick, state.nextAt - now)
      return
    }
    state.nextAt = slot(table, now).nextAt
    setTimeout(tick, state.nextAt - now)
    // A delayed timer only triggers once, without replaying missed slots.
    void fetch(url, { method: 'POST', headers: { 'X-Stock-Trigger': 'schedule' },
      signal: AbortSignal.timeout(10_000), redirect: 'error' })
      .then(async res => {
        await res.body?.cancel()
        if (res.status !== 202) console.warn(new Date().toISOString(), 'trigger', res.status)
      }).catch(() => console.error(new Date().toISOString(), '整理接口连接失败'))
  }
  tick()
  return state
}
