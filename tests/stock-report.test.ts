import { afterEach, describe, expect, it, vi } from 'vitest'
import { persistStockRuns, readStockRuns, STOCK_LOG_KEY, type StockRun } from '../src/lib/stock-report'

const run: StockRun = { id: 'test', scope: 'https://xianyu.example', source: 'auto', startedAt: '2026-12-13T12:00:00Z', status: 'success', message: '已完成', cards: [] }
afterEach(() => vi.unstubAllGlobals())

describe('整理执行记录', () => {
  it('隔离不同系统，刷新时将未确认的旧运行标记中止', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([run, { ...run, id: 'running', status: 'running' }, { ...run, scope: 'https://other.example' }]) })
    expect(readStockRuns(run.scope, true)).toHaveLength(2)
    expect(readStockRuns(run.scope, true)[1].status).toBe('aborted')
    expect(readStockRuns(run.scope)[1].status).toBe('running')
  })
  it('损坏的记录不影响订单配置，最多保存二十条', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => '{bad', setItem })
    expect(readStockRuns(run.scope)).toEqual([])
    persistStockRuns(Array.from({ length: 30 }, (_, index) => ({ ...run, id: `${index}` })))
    expect(setItem.mock.calls[0][0]).toBe(STOCK_LOG_KEY)
    expect(JSON.parse(setItem.mock.calls[0][1])).toHaveLength(20)
  })
})
