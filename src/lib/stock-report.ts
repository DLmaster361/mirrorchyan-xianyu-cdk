export interface StockCardResult {
  id: number
  name: string
  outcome: 'updated' | 'unchanged'
  keys: number
  downloadableKeys: number
  quotaKeys: number
  quotaRows: number
  restrictedKeys: number
  removedRows: number
}

export interface StockRun {
  id: string
  scope: string
  source: 'auto' | 'manual'
  startedAt: string
  finishedAt?: string
  status: 'running' | 'success' | 'skipped' | 'error' | 'aborted'
  message: string
  cards: StockCardResult[]
}

export const STOCK_LOG_KEY = 'mirror-desk:stock-runs:v1'

export function readStockRuns(scope: string, interrupted = false): StockRun[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(STOCK_LOG_KEY) || '[]')
    if (!Array.isArray(data)) return []
    return data.filter((run): run is StockRun => run?.scope === scope && typeof run.id === 'string'
      && typeof run.startedAt === 'string' && typeof run.message === 'string'
      && ['running', 'success', 'skipped', 'error', 'aborted'].includes(run.status) && Array.isArray(run.cards))
      .slice(0, 20).map(run => interrupted && run.status === 'running'
        ? { ...run, status: 'aborted', message: '上次页面退出或刷新，整理结果未确认' } : run)
  } catch { return [] }
}

export function persistStockRuns(runs: StockRun[]) {
  // No CDKs, signed download URLs or credentials belong in the activity log.
  localStorage.setItem(STOCK_LOG_KEY, JSON.stringify(runs.slice(0, 20)))
}
