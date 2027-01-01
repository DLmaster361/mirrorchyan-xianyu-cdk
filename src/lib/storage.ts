import type { Batch, Order, Settings } from '../types'

export const SETTINGS_KEY = 'mirror-desk:settings:v1'
export const ORDERS_KEY = 'mirror-desk:orders:v1'
export const BATCH_KEY = 'mirror-desk:batch:v1'

export function defaultSettings(): Settings {
  return {
    xianyuUrl: '', accessToken: '', refreshToken: '', rid: '', os: '', arch: '',
    channel: 'stable', downloadMiB: 2, targets: {},
  }
}

export function readSettings(): Settings {
  const raw = localStorage.getItem(SETTINGS_KEY)
  if (!raw) return defaultSettings()
  const parsed = JSON.parse(raw) as Partial<Settings>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('本地配置格式无效')
  const result = defaultSettings()
  for (const key of ['xianyuUrl', 'accessToken', 'refreshToken', 'rid', 'os', 'arch', 'channel'] as const) {
    if (typeof parsed[key] === 'string') result[key] = parsed[key]
  }
  if (Number.isInteger(parsed.downloadMiB) && parsed.downloadMiB! >= 1 && parsed.downloadMiB! <= 5) {
    result.downloadMiB = parsed.downloadMiB!
  }
  if (parsed.targets && typeof parsed.targets === 'object' && !Array.isArray(parsed.targets)) {
    result.targets = Object.fromEntries(Object.entries(parsed.targets).filter(([, value]) => typeof value === 'string'))
  }
  return result
}

// Previous releases stored an extra RID for bulk checkout. Keep only the original snapshot.
function normalizeStoredRid(record: object, rid: string) {
  if ('confirmedRid' in record) {
    if (record.confirmedRid !== rid) throw new Error('本地订单的资源 RID 不一致，请核对原始记录')
    delete record.confirmedRid
  }
}

export function readOrders(): Order[] {
  const raw = localStorage.getItem(ORDERS_KEY)
  if (!raw) return []
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed) || parsed.some(order => !order || typeof order.id !== 'string' || !order.snapshot || !Array.isArray(order.events))) {
    throw new Error('本地订单格式无效，请保留原始数据后处理')
  }
  for (const order of parsed as Order[]) {
    const bulk = order.bulk
    if (!bulk) continue
    if (typeof bulk !== 'object') throw new Error('本地批量订单格式无效')
    normalizeStoredRid(bulk, order.snapshot.rid)
    if (!Number.isInteger(bulk.count) || bulk.count < 2 || bulk.count > 200
      || typeof order.snapshot.rid !== 'string' || !/^[\w-]{1,120}$/.test(order.snapshot.rid) || !Array.isArray(bulk.items)
      || bulk.items.length > bulk.count || bulk.items.some(item => !item || typeof item.cdk !== 'string'
        || typeof item.expiresAt !== 'string' || typeof item.blocked !== 'boolean' || typeof item.transferred !== 'boolean')
      || (bulk.submittedAt !== undefined && !Number.isFinite(bulk.submittedAt))
      || (bulk.attributedAt && (!order.paidAt || bulk.items.length !== bulk.count))
      || (order.importedAt && (!bulk.attributedAt || !Array.isArray(bulk.importedIndexes)))) {
      throw new Error('本地批量订单格式无效，请保留原始数据后处理')
    }
  }
  return parsed
}

export function persistSettings(settings: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}

export function persistOrders(orders: Order[]) {
  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders))
}

export function readBatch(): Batch | null {
  const raw = localStorage.getItem(BATCH_KEY)
  if (!raw) return null
  const parsed = JSON.parse(raw) as Batch | null
  if (parsed === null) return null
  if (typeof parsed !== 'object' || typeof parsed.id !== 'string' || !parsed.id
    || !Number.isInteger(parsed.total) || parsed.total < 1 || parsed.total > 1000
    || !['running', 'paused', 'done', 'stopped'].includes(parsed.status)
    || !parsed.snapshot || typeof parsed.snapshot.xianyuUrl !== 'string'
    || !Number.isInteger(parsed.snapshot.cardId) || parsed.snapshot.cardId < (parsed.snapshot.localOnly ? 0 : 1)
    || typeof parsed.snapshot.rid !== 'string'
    || !['monthly', 'quarterly', 'annual'].includes(parsed.snapshot.plan)
    || !['temporary', 'exclusive'].includes(parsed.snapshot.kind)
    || !['alipay', 'weixin'].includes(parsed.snapshot.payment)) {
    throw new Error('本地补货任务格式无效，请保留原始数据后处理')
  }
  normalizeStoredRid(parsed, parsed.snapshot.rid)
  if (parsed.status === 'running') parsed.status = 'paused'
  return parsed
}

export function persistBatch(batch: Batch | null) {
  localStorage.setItem(BATCH_KEY, JSON.stringify(batch))
}

export function normalizeBase(value: string): string {
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请填写不带账号、查询参数或锚点的 HTTP(S) 系统根地址')
  }
  return url.href.replace(/\/$/, '').replace(/\/api\/v1$/, '')
}
