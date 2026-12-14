import { afterEach, describe, expect, it, vi } from 'vitest'
import { dailySchedule, midnight, slot, startTrigger } from '../scheduler/trigger'
import { finishChecks, inventory, observe, probe, type Monitor } from '../scheduler/watch'
import type { CdkStatus } from '../scheduler/stock'

const day = 86_400_000
const mon = Date.parse('2026-12-14T00:00:00+08:00')
const minute = 60_000
const sale = { order_no: 'one', created_at: '2026-11-29 16:00:00', auto_delivered: true, delivery_card_sent: true, delivery_card_id: 7 }
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('容器每日排班', () => {
  it('仅计最近十四个完整北京时间自然日、已发货、匹配卡券的不同订单', () => {
    const plan = dailySchedule([sale, sale,
      { ...sale, order_no: 'two', placed_at: '2026-12-13 23:59:59' },
      { ...sale, order_no: 'early', created_at: '2026-11-29 15:59:59' },
      { ...sale, order_no: 'late', placed_at: '2026-12-14 00:00:00' },
      { ...sale, order_no: 'other', delivery_card_id: 8 },
      { ...sale, order_no: 'failed', auto_delivered: false },
      { ...sale, order_no: 'not-sent', delivery_card_sent: false }], [7], mon + day - 1)
    expect(plan.start).toBe(mon - 14 * day)
    expect(plan.orders).toBe(2)
    expect(plan.counts[0]).toBe(1)
    expect(plan.counts[23]).toBe(1)
    expect(dailySchedule([sale], [7], mon + day).orders).toBe(0)
  })

  it('同星期权重更高，高峰每分钟，低谷每半小时，整点切换', () => {
    const rows = Array.from({length: 15}, (_,i) => ({...sale, order_no: String(i)}))
    const { minutes } = dailySchedule(rows, [7], mon)
    expect(minutes[0]).toBe(1)
    expect(minutes[5]).toBe(30)
    expect(dailySchedule(rows.map(r => ({ ...r, placed_at: '2026-12-01 00:00:00' })), [7], mon).minutes[0]).toBeGreaterThan(1)
    expect(slot(minutes, mon)).toEqual({ interval: 1, nextAt: mon + minute })
    expect(slot(minutes, mon - 1).nextAt).toBe(mon)
    expect(midnight(mon - 1)).toBe(mon - day)
  })

  it('轮询串行调用本地接口，不追赶堆积任务', async () => {
    vi.useFakeTimers()
    const post = vi.fn(async () => new Response(null))
    vi.stubGlobal('fetch', post)
    startTrigger('http://localhost/v1/scan')
    await vi.advanceTimersByTimeAsync(5999)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledWith('http://localhost/v1/scan', expect.objectContaining({ method: 'POST' }))
  })
})

const card = (lines: string) => ({ id: 7, name: '', type: 'data', enabled: true, data_content: lines })
const initial = (): Monitor => ({ counts: inventory(card('A\nA\nA\nB')).counts, watches: {} })
const ok: CdkStatus = { available: true, downloadAvailable: true, expiresAt: mon + day }
const quota: CdkStatus = { ...ok, downloadAvailable: false, unavailableReason: 'quota' }

describe('出库后复查', () => {
  it('同时进出货以逐码计数识别，纯重排不触发，持久化状态无卡密', () => {
    const state = initial()
    expect(observe(card('B\nA\nA\nA'), state, true, mon).added).toBe(false)
    expect(Object.keys(state.watches)).toHaveLength(0)
    expect(observe(card('A\nB\nC\nC'), state, true, mon).added).toBe(true)
    expect(Object.keys(state.watches)).toHaveLength(1)
    expect(JSON.stringify(state)).not.toContain('"A"')
    expect([...observe(card('A\nB\nC\nC'), state, true, mon + 5 * minute).due.values()]).toEqual(['A'])
  })
  it('重复出库延长截止时间，保留原复查时间，余量为零立即停止', () => {
    const state = initial()
    observe(card('A\nA'), state, true, mon)
    observe(card('A'), state, true, mon + 4 * minute)
    expect(Object.values(state.watches)).toEqual([{ next: mon + 5 * minute, until: mon + 64 * minute }])
    expect(observe(card(''), state, true, mon + 5 * minute).due.size).toBe(0)
    expect(Object.keys(state.watches)).toHaveLength(0)
  })
  it('独享不跟踪，逐码凭据优先于卡券默认类型', () => {
    const state = initial()
    observe(card('A\nA'), state, false, mon)
    expect(Object.keys(state.watches)).toHaveLength(0)
    const hash = Object.keys(state.counts)[0]
    observe({ ...card('A'), mirrorchyan_imports: { [hash]: { orderId: '1', rows: 5, kind: 'temporary', at: '' } } }, state, false, mon)
    expect(Object.keys(state.watches)).toHaveLength(1)
  })
  it('五分钟复查一次，共一小时，跨重启不丢失', async () => {
    let state = initial()
    observe(card('A'), state, true, mon)
    const query = vi.fn(async () => ok)
    for (let i = 1; i <= 65; i++) {
      const now = mon + i * minute
      state = JSON.parse(JSON.stringify(state))
      const { due, keys } = observe(card('A'), state, true, now)
      const checked = new Map()
      expect(await probe(due, checked, query)).toEqual({ alert: false, failures: 0 })
      finishChecks(state, keys, checked, now, false)
    }
    expect(query).toHaveBeenCalledTimes(12)
    expect(Object.keys(state.watches)).toHaveLength(0)
  })
  it('发现耗尽立即请求整理，排序确认后结束复查', async () => {
    const state = initial()
    observe(card('A\nB'), state, true, mon)
    const now = mon + 5 * minute
    const { due, keys } = observe(card('A\nB'), state, true, now)
    const checked = new Map()
    const query = vi.fn(async () => quota)
    expect(await probe(due, checked, query)).toEqual({ alert: true, failures: 0 })
    expect(query.mock.calls).toHaveLength(1)
    expect(checked.get('A')).toEqual(quota)
    finishChecks(state, keys, checked, now, true)
    expect(Object.keys(state.watches)).toHaveLength(0)
  })
  it('网络错误不当作耗尽，下一次继续检查', async () => {
    const state = initial()
    observe(card('A'), state, true, mon)
    const now = mon + 5 * minute
    const { due, keys } = observe(card('A'), state, true, now)
    const checked = new Map()
    expect(await probe(due, checked, async () => { throw new Error('offline') })).toEqual({ alert: false, failures: 1 })
    finishChecks(state, keys, checked, now, false)
    expect(Object.values(state.watches)[0].next).toBe(now + 5 * minute)
  })
})
