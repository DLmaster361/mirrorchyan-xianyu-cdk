import type { Card, ImportReceipt, Order, Settings } from '../types'
import { normalizeBase, persistSettings } from './storage'
import { requestJson } from './http'
import { usableIndexes } from './bulk'
import { cdkFingerprint, appendCdks } from './stock'

interface XianyuResponse<T> { success?: boolean; data?: T; message?: string; token?: string; refresh_token?: string }

export class XianyuUnavailableError extends Error {
  constructor(message: string, public readonly uncertain = false) { super(message) }
}

export class XianyuClient {
  constructor(private settings: Settings, private saveSettings = persistSettings) {}

  protected async request<T>(path: string, init: RequestInit = {}, refreshed = false): Promise<T> {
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

  async importCdk(order: Order, signal?: AbortSignal, indexes = usableIndexes(order)): Promise<'inserted' | 'existing'> {
    const bulk = order.bulk
    if (bulk) {
      if (!bulk.attributedAt || !order.paidAt || bulk.items.length !== bulk.count
        || !indexes.length || indexes.join() !== usableIndexes(order).join()) throw new Error('批量分成未完成或可用 CDK 有变，请重新核对')
    } else if (!order.cdk || !order.redeemedAt) throw new Error('付款与首次下载完成后才能录入')
    if (normalizeBase(order.snapshot.xianyuUrl) !== normalizeBase(this.settings.xianyuUrl)) throw new Error('请连接此订单创建时使用的闲鱼系统地址后重试')
    const keys = bulk ? indexes.map(i => bulk.items[i].cdk) : [order.cdk!]
    const entries = await Promise.all(keys.map(async cdk => ({ cdk, fingerprint: await cdkFingerprint(cdk) })))
    const orderId = bulk ? await cdkFingerprint(order.id) : order.id
    signal?.throwIfAborted()
    const card = await this.card(order.snapshot.cardId, signal)
    const markers = card.mirrorchyan_imports ?? {}
    const missing = entries.filter(({ fingerprint }) => !markers[fingerprint])
    if (!missing.length) return 'existing'
    const content = appendCdks(card.data_content || '', missing.map(item => item.cdk), order.snapshot.kind)
    signal?.throwIfAborted()
    const latest = await this.card(card.id, signal)
    if (entries.every(({ fingerprint }) => latest.mirrorchyan_imports?.[fingerprint])) return 'existing'
    if ((latest.data_content || '') !== (card.data_content || '') || JSON.stringify(latest.mirrorchyan_imports ?? {}) !== JSON.stringify(markers)) {
      throw new Error('卡券库存刚刚发生变化，本次未写入，请重试')
    }
    signal?.throwIfAborted()
    const receipt: ImportReceipt = { orderId, rows: order.snapshot.kind === 'temporary' ? 5 : 1, kind: order.snapshot.kind, at: new Date().toISOString() }
    const receipts = { ...markers }
    for (const { fingerprint } of missing) receipts[fingerprint] = receipt
    try {
      await this.request(`/cards/${card.id}`, {
        method: 'PUT', signal,
        body: JSON.stringify({ data_content: content, mirrorchyan_imports: receipts }),
      })
      const verified = await this.card(card.id, signal)
      if (!entries.every(({ fingerprint }) => verified.mirrorchyan_imports?.[fingerprint])) throw new Error('写入结果未确认，请保持此订单并重试核对')
    } catch (error) {
      if (error instanceof XianyuUnavailableError) throw new XianyuUnavailableError(error.message, true)
      throw error
    }
    return 'inserted'
  }
}
