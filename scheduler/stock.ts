import type { Snapshot } from '../src/types'
import { XianyuClient, XianyuUnavailableError } from '../src/lib/xianyu'
import { requestJson } from '../src/lib/http'
import { PLATFORM_ID } from '../src/lib/platform'
import { stockLines } from '../src/lib/stock'
import type { Sale } from './trigger'

const base = 'https://mirrorchyan.com'
interface MirrorResult<T> { code?: number; ec?: number; data: T }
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
  source: 'auto'
  trigger?: string
  startedAt: string
  finishedAt?: string
  status: 'running' | 'success' | 'skipped' | 'error' | 'aborted'
  message: string
  cards: StockCardResult[]
}

export type CdkStatus = { available: false } | { available: true; expiresAt: number; downloadAvailable: boolean; unavailableReason?: 'quota' | 'restricted' }

export async function reorderCdks(content: string, query: (cdk: string) => Promise<CdkStatus>, now = Date.now): Promise<string> {
  const candidates = stockLines(content)
  const statuses = new Map<string, CdkStatus>()
  // Query each key once, sequentially; unknown states must never remove inventory.
  for (const line of candidates) {
    const value = line.trim()
    if (!statuses.has(value)) {
      const status = await query(value)
      if (status.available && !Number.isFinite(status.expiresAt)) throw new Error('CDK 到期时间无效，本次未修改库存')
      statuses.set(value, status)
    }
  }
  const timestamp = now()
  const usable = (value: string) => {
    const status = statuses.get(value)!
    return status.available && status.expiresAt > timestamp
  }
  return candidates.filter(line => usable(line.trim()))
    .sort((a, b) => {
      const first = statuses.get(a.trim())!
      const second = statuses.get(b.trim())!
      if (!first.available || !second.available) return 0
      return Number(second.downloadAvailable) - Number(first.downloadAvailable) || first.expiresAt - second.expiresAt
    })
    .join('\n')
}

// Lookup expiry, then check download eligibility without following the returned URL.
export async function queryCdk(cdk: string, snapshot: Pick<Snapshot, 'rid' | 'os' | 'arch' | 'channel'>, signal?: AbortSignal): Promise<CdkStatus> {
  const query = new URLSearchParams({ cdk: cdk.trim() })
  const result = await requestJson<MirrorResult<{ cdk?: string; expired_at?: string }>>(`${base}/api/billing/order/query?${query}`, { signal })
    .catch(() => { throw new Error(signal?.aborted ? '操作已暂停' : 'CDK 状态查询失败，本次未修改库存，请重试') })
  if (result.code === 21002 && result.ec === 404) return { available: false }
  if (result.code !== 0 && result.ec !== 200) throw new Error('CDK 状态查询失败，本次未修改库存，请重试')
  if (result.data?.cdk?.trim() !== cdk.trim() || typeof result.data.expired_at !== 'string') {
    throw new Error('CDK 查询结果不完整，本次未修改库存')
  }
  // Official timestamps without an offset use China Standard Time.
  let timestamp = result.data.expired_at.trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp)) timestamp += '+08:00'
  const expiresAt = Date.parse(timestamp)
  if (!Number.isFinite(expiresAt)) throw new Error('CDK 到期时间无效，本次未修改库存')
  if (expiresAt <= Date.now()) return { available: false }
  const params = new URLSearchParams({ cdk: cdk.trim(), user_agent: PLATFORM_ID, channel: snapshot.channel })
  if (snapshot.os) params.set('os', snapshot.os)
  if (snapshot.arch) params.set('arch', snapshot.arch)
  const update = await requestJson<MirrorResult<{ version_name?: string; url?: string }>>(
    `${base}/api/resources/${encodeURIComponent(snapshot.rid)}/latest?${params}`, { signal }, [403],
  ).catch(() => { throw new Error(signal?.aborted ? '操作已暂停' : 'CDK 下载状态查询失败，本次未修改库存，请重试') })
  if (update.code === 7001 || update.code === 7002) return { available: false }
  // A daily quota rejection is temporary; retain all remaining rows for later use.
  if ([7003, 7004, 7005, 8009].includes(update.code ?? -1)) return {
    available: true, expiresAt, downloadAvailable: false, unavailableReason: update.code === 7003 ? 'quota' : 'restricted',
  }
  if (update.code !== 0 || !update.data?.version_name || !update.data.url) {
    throw new Error('无法确认 CDK 下载状态，请检查资源配置或稍后重试；本次未修改库存')
  }
  return { available: true, expiresAt, downloadAvailable: true }
}

export class StockClient extends XianyuClient {
  async sales(start: number): Promise<Sale[]> {
    const sales: Sale[] = []
    for (let page = 1; ; page++) {
      const rows = await this.request<Sale[]>('/orders/?page_size=250&page=' + page)
      if (!Array.isArray(rows)) throw new Error('订单列表格式异常')
      if (!rows.length) return sales
      if (page > 1 && rows[0].order_no === sales[0].order_no) throw new Error('订单分页异常')
      sales.push(...rows)
      if (Date.parse(rows.at(-1)!.created_at.replace(' ', 'T') + 'Z') < start) return sales
    }
  }

  async reorderCard(id: number, resource: Pick<Snapshot, 'rid' | 'os' | 'arch' | 'channel'>, signal?: AbortSignal, states = new Map<string, CdkStatus>()): Promise<StockCardResult> {
    const card = await this.card(id, signal)
    const content = await reorderCdks(card.data_content || '', async cdk => {
      const state = states.get(cdk) ?? await queryCdk(cdk, resource, signal)
      states.set(cdk, state)
      return state
    })
    const values = [...new Set(stockLines(card.data_content || '').map(line => line.trim()))].map(key => states.get(key)!)
    const quota = (cdk: string) => { const state = states.get(cdk.trim()); return state?.available && state.unavailableReason === 'quota' }
    const result: StockCardResult = {
      id, name: card.name, outcome: 'unchanged', keys: values.length,
      downloadableKeys: values.filter(state => state.available && state.downloadAvailable).length,
      quotaKeys: values.filter(state => state.available && state.unavailableReason === 'quota').length,
      quotaRows: stockLines(content).filter(quota).length,
      restrictedKeys: values.filter(state => state.available && state.unavailableReason === 'restricted').length,
      removedRows: stockLines(card.data_content || '').length - stockLines(content).length,
    }
    signal?.throwIfAborted()
    if (content === (card.data_content || '')) return result
    const latest = await this.card(id, signal)
    if ((latest.data_content || '') !== (card.data_content || '')
      || JSON.stringify(latest.mirrorchyan_imports ?? {}) !== JSON.stringify(card.mirrorchyan_imports ?? {})) {
      throw new Error('卡券库存刚刚发生变化，本次未写入，等待下次排序')
    }
    signal?.throwIfAborted()
    try {
      // Reordering never adds rows or alters import receipts.
      await this.request(`/cards/${id}`, { method: 'PUT', signal, body: JSON.stringify({ data_content: content }) })
      const verified = await this.card(id, signal)
      if ((verified.data_content || '') !== content) throw new Error('卡券排序写入结果未确认，将在下次重新读取库存')
    } catch (error) {
      if (error instanceof XianyuUnavailableError) throw new XianyuUnavailableError(error.message, true)
      throw error
    }
    return { ...result, outcome: 'updated' }
  }
}
