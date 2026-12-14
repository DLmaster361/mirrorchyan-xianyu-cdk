import type { Card, ImportReceipt, Order, Settings, Snapshot } from '../types'
import { normalizeBase, persistSettings } from './storage'
import { requestJson } from './http'
import { cdkFingerprint, insertCdk, reorderCdks, stockLines, type CdkStatus } from './stock'
import { queryCdk } from './mirror'
import type { StockCardResult } from './stock-report'

interface XianyuResponse<T> { success?: boolean; data?: T; message?: string; token?: string; refresh_token?: string }

export class XianyuUnavailableError extends Error {
  constructor(message: string, public readonly uncertain = false) { super(message) }
}

export class XianyuClient {
  constructor(private settings: Settings, private saveSettings = persistSettings) {}

  private async request<T>(path: string, init: RequestInit = {}, refreshed = false): Promise<T> {
    if (!refreshed && !this.settings.accessToken && this.settings.refreshToken) {
      try { await this.refresh(init.signal ?? undefined) }
      catch { throw new XianyuUnavailableError('闲鱼会话刷新失败') }
      refreshed = true
    }
    const url = `${normalizeBase(this.settings.xianyuUrl)}/api/v1${path}`
    const headers = new Headers(init.headers)
    headers.set('Content-Type', 'application/json')
    if (this.settings.accessToken) headers.set('Authorization', `Bearer ${this.settings.accessToken}`)
    let data: XianyuResponse<T> & T
    try {
      data = await requestJson(url, { ...init, headers })
    } catch (error) {
      if (!refreshed && this.settings.refreshToken && error instanceof Error && /未登录|登录已失效|登录已过期|401/.test(error.message)) {
        try { await this.refresh(init.signal ?? undefined) }
        catch (refreshError) {
          if (init.signal?.aborted) throw refreshError
          throw new XianyuUnavailableError(refreshError instanceof Error ? refreshError.message : '闲鱼登录已失效')
        }
        return this.request(path, init, true)
      }
      if (init.signal?.aborted) throw error
      throw new XianyuUnavailableError(error instanceof Error ? error.message : '闲鱼接口不可用')
    }
    if (data.success === false) {
      const message = data.message || '闲鱼接口操作失败'
      if (/未登录|登录.*失效|登录.*过期|认证|鉴权|401|403/.test(message)) throw new XianyuUnavailableError(message)
      throw new Error(message)
    }
    return (data.data !== undefined ? data.data : data) as T
  }

  async login(username: string, password: string): Promise<void> {
    const base = normalizeBase(this.settings.xianyuUrl)
    const result = await requestJson<XianyuResponse<never>>(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
    })
    if (!result.success || !result.token) throw new Error(result.message || '登录失败')
    this.settings.xianyuUrl = base
    this.settings.accessToken = result.token
    this.settings.refreshToken = result.refresh_token || ''
    this.saveSettings(this.settings)
  }

  private async refresh(signal?: AbortSignal) {
    const result = await requestJson<XianyuResponse<never>>(`${normalizeBase(this.settings.xianyuUrl)}/api/v1/auth/refresh`, {
      method: 'POST', signal, headers: { Authorization: `Bearer ${this.settings.refreshToken}`, 'Content-Type': 'application/json' }, body: '{}',
    })
    if (!result.success || !result.token) throw new Error('登录已过期，请重新连接闲鱼系统')
    this.settings.accessToken = result.token
    this.settings.refreshToken = result.refresh_token || ''
    this.saveSettings(this.settings)
  }

  async cards(signal?: AbortSignal): Promise<Card[]> {
    const result = await this.request<{ list: Card[] }>('/cards/?page_size=9999&lite=1', { signal })
    if (!Array.isArray(result.list)) throw new Error('闲鱼卡券列表格式不兼容；当前支持 xianyu-auto-reply-golang')
    return result.list.filter(card => card.type === 'data')
  }

  async card(id: number, signal?: AbortSignal): Promise<Card> {
    const card = await this.request<Card>(`/cards/${id}`, { signal })
    if (card.id !== id || card.type !== 'data' || card.enabled === false) throw new Error('目标卡券不存在、未启用或不是批量数据卡券')
    if (typeof card.data_content !== 'string' && card.data_content != null) throw new Error('目标卡券内容格式不兼容')
    return card
  }

  async reorderCard(id: number, resource: Pick<Snapshot, 'rid' | 'os' | 'arch' | 'channel'>, signal?: AbortSignal, onProgress?: (checked: number) => void): Promise<StockCardResult> {
    const card = await this.card(id, signal)
    const states = new Map<string, CdkStatus>()
    const content = await reorderCdks(card.data_content || '', async cdk => {
      const state = await queryCdk(cdk, resource, signal)
      states.set(cdk, state)
      onProgress?.(states.size)
      return state
    })
    const values = [...states.values()]
    const quota = (cdk: string) => { const state = states.get(cdk.trim()); return state?.available && state.unavailableReason === 'quota' }
    const result: StockCardResult = {
      id, name: card.name, outcome: 'unchanged', keys: states.size,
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

  async importCdk(order: Order, signal?: AbortSignal): Promise<'inserted' | 'existing'> {
    if (!order.cdk || !order.redeemedAt) throw new Error('付款与首次下载完成后才能录入')
    if (normalizeBase(order.snapshot.xianyuUrl) !== normalizeBase(this.settings.xianyuUrl)) throw new Error('请连接此订单创建时使用的闲鱼系统地址后重试')
    const fingerprint = await cdkFingerprint(order.cdk)
    const card = await this.card(order.snapshot.cardId, signal)
    const markers = card.mirrorchyan_imports ?? {}
    if (markers[fingerprint]) return 'existing'
    const content = await insertCdk(card.data_content || '', order.cdk, order.snapshot.kind, cdk => queryCdk(cdk, order.snapshot, signal))
    signal?.throwIfAborted()
    const latest = await this.card(card.id, signal)
    if (latest.mirrorchyan_imports?.[fingerprint]) return 'existing'
    if ((latest.data_content || '') !== (card.data_content || '') || JSON.stringify(latest.mirrorchyan_imports ?? {}) !== JSON.stringify(markers)) {
      throw new Error('卡券库存刚刚发生变化，本次未写入，请重试')
    }
    const receipt: ImportReceipt = { orderId: order.id, rows: order.snapshot.kind === 'temporary' ? 5 : 1, kind: order.snapshot.kind, at: new Date().toISOString() }
    try {
      await this.request(`/cards/${card.id}`, {
        method: 'PUT', signal,
        body: JSON.stringify({ data_content: content, mirrorchyan_imports: { ...markers, [fingerprint]: receipt } }),
      })
      const verified = await this.card(card.id, signal)
      if (!verified.mirrorchyan_imports?.[fingerprint]) throw new Error('写入结果未确认，请保持此订单并重试核对')
    } catch (error) {
      if (error instanceof XianyuUnavailableError) throw new XianyuUnavailableError(error.message, true)
      throw error
    }
    return 'inserted'
  }
}
