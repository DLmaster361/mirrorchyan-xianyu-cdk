import { afterEach, describe, expect, it, vi } from 'vitest'
import { slot, startTrigger, validateSchedule } from '../scheduler/trigger'

function week() {
  return Array.from({ length: 7 }, () => Array<number>(24).fill(30))
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('容器定时整理', () => {
  it('拒绝缺失时段、非法间隔和零间隔', () => {
    expect(() => validateSchedule(week().slice(1))).toThrow()
    const table = week()
    table[1].pop()
    expect(() => validateSchedule(table)).toThrow()
    table[1].push(0)
    expect(() => validateSchedule(table)).toThrow()
    table[1][23] = 60
    expect(() => validateSchedule(table)).toThrow()
  })

  it('按北京时间从周日跨到周一，到整点切换频率', () => {
    const table = week()
    table[0][0] = 1
    const mon = Date.parse('2026-12-14T00:00:00+08:00')
    expect(slot(table, mon - 1)).toEqual({ interval: 30, nextAt: mon })
    expect(slot(table, mon)).toEqual({ interval: 1, nextAt: mon + 60_000 })
    expect(slot(table, mon + 3600_000)).toEqual({ interval: 30, nextAt: mon + 5400_000 })
  })

  it('启动后通过 POST 调用整理，跨时段自动变频，不依赖页面', async () => {
    vi.useFakeTimers()
    const start = Date.parse('2026-12-13T23:30:00+08:00')
    vi.setSystemTime(start)
    const post = vi.fn(async () => new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', post)
    const table = week()
    table[0][0] = 1
    const state = startTrigger(validateSchedule(table), 'http://localhost/v1/reorder')
    expect(post).toHaveBeenCalledWith('http://localhost/v1/reorder', expect.objectContaining({ method: 'POST' }))
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(post).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_001)
    expect(post).toHaveBeenCalledTimes(3)
    expect(state.nextAt).toBe(start + 32 * 60_000)
  })

  it('计时器提前唤醒时只在到点后发一次请求', async () => {
    vi.useFakeTimers()
    const post = vi.fn(async () => new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', post)
    const now = Date.parse('2026-12-14T01:30:00+08:00')
    vi.setSystemTime(now)
    startTrigger(week(), 'http://localhost/v1/reorder')
    vi.setSystemTime(now - 2)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(post).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('同一时段内重启不重复触发，错过多轮只执行一次', async () => {
    vi.useFakeTimers()
    const post = vi.fn(async () => new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', post)
    const now = Date.parse('2026-12-14T03:04:10+08:00')
    vi.setSystemTime(now)
    startTrigger(week(), 'http://localhost/v1/reorder', now - 180_000)
    expect(post).not.toHaveBeenCalled()
    vi.setSystemTime(now + 3 * 3600_000)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(post).toHaveBeenCalledTimes(1)
  })
})
