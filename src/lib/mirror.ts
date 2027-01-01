import type { Order, Plan, PlanDetail, Payment, Snapshot } from '../types'
import { MIB } from '../types'
import { BulkMismatch, parseBulk } from './bulk'
import { requestJson } from './http'
import { nonJsonError, previewRequestUrl } from './preview'
import { resolvePaymentUrl } from './payment'
import { PLATFORM_ID } from './platform'

const base = (import.meta.env.VITE_MIRROR_BASE || '/bridge/mirror').replace(/\/$/, '')
const redeemUrl = import.meta.env.VITE_REDEEM_URL || '/bridge/redeem'

interface MirrorResult<T> { code?: number; ec?: number; data: T; msg?: string; message?: string }

async function mirrorJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const result = await requestJson<MirrorResult<T>>(`${base}/api/${path}`, { signal })
  if (result.code !== 0 && result.ec !== 200) throw new Error(result.msg || result.message || 'Mirror 酱接口返回错误')
  return result.data
}

export async function loadPlans(signal?: AbortSignal): Promise<Plan[]> {
  const data = await mirrorJson<{ home: Plan[]; more: Plan[] }>('misc/plan', signal)
  return [...data.home, ...data.more]
}

export function loadPlan(planId: string, signal?: AbortSignal): Promise<PlanDetail> {
  return mirrorJson(`misc/plan/${encodeURIComponent(planId)}`, signal)
}

export async function createPayment(plan: PlanDetail, payment: Payment, signal?: AbortSignal, count = 1) {
  const planId = payment === 'alipay' ? plan.alipay_id : plan.weixin_id
  if (!planId) throw new Error('该套餐暂不支持所选支付方式')
  const query = new URLSearchParams({ plan_id: planId, source: PLATFORM_ID })
  if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error('每笔订单限购 1–200 张')
  if (count > 1) query.set('buy_count', String(count))
  const result = await mirrorJson<{ buy_count?: number; custom_order_id: string; pay_url?: string; html?: string; amount: number; title: string }>(
    `billing/order/${payment}/create?${query}`, signal,
  )
  if (typeof result?.custom_order_id !== 'string' || !result.custom_order_id.trim()) throw new Error('支付接口没有返回订单号，请到官方查询订单后再继续')
  if (count > 1 && !/^[\w-]{1,128}$/.test(result.custom_order_id)) throw new Error('批量订单号格式不兼容，请核对官方订单')
  const unit = Math.round(Number(plan.price) * 100)
  if ((count > 1 || Number(result.buy_count) > 1) && (result.buy_count !== count || unit <= 0 || result.amount !== unit * count)) {
    throw new Error('官方返回的购买数量或金额与套餐不符，已停止展示付款码，请刷新价格后重试')
  }
  return { ...result, pay_url: resolvePaymentUrl(result) }
}

export async function queryPayment(id: string, signal?: AbortSignal, count = 1) {
  const query = new URLSearchParams({ custom_order_id: id })
  const result = await requestJson<MirrorResult<Record<string, unknown>>>(`${base}/api/billing/order/query?${query}`, { signal })
  if (result.code !== 0 || !result.data) return null
  if (count > 1) return { items: parseBulk(result.data, id, count) }
  if (Array.isArray(result.data.items)) throw new BulkMismatch('单张订单收到批量查单结果，请核对官方订单')
  if (typeof result.data.cdk !== 'string' || !result.data.cdk.trim()) return null
  return { cdk: result.data.cdk.trim(), expiresAt: typeof result.data.expired_at === 'string' ? result.data.expired_at : undefined }
}

export async function preflightProject(rid: string, signal?: AbortSignal) {
  const projects = await mirrorJson<{ resource: string }[]>('misc/project', signal)
  if (!Array.isArray(projects) || !projects.some(p => p.resource === rid)) {
    throw new Error('官方项目列表中未找到此 RID，请核对大小写')
  }
}

export async function checkInBulk(order: Order, signal?: AbortSignal) {
  const bulk = order.bulk
  if (!bulk || !order.paidAt || bulk.count < 2 || bulk.items.length !== bulk.count || bulk.confirmedRid !== order.snapshot.rid) {
    throw new Error('批量订单或分成 RID 尚未确认')
  }
  const url = previewRequestUrl(`${base}/api/billing/order/batch/check_in`)
  const response = await fetch(url, {
    method: 'POST', signal: AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]),
    headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
    body: JSON.stringify({ custom_order_id: order.id, rid: order.snapshot.rid, confirm_rid: bulk.confirmedRid }),
  }).catch(() => { throw new Error('分成提交结果未确认，请稍后继续处理原订单') })
  const result = await response.json().catch(() => null)
  if (response.ok && result?.ec === 200 && result.completed === true) return
  if (result?.ec === 429 || response.status === 429) throw new Error('分成提交过于频繁，请至少间隔 20 秒重试')
  if (result?.msg === 'Project unavailable') throw new Error('该项目暂不支持分成，请核对官方订单')
  if (result?.msg === 'No eligible codes') throw new Error('本批没有可分成的 CDK，请核对官方订单')
  throw new Error('官方未确认整批分成完成，请稍后继续处理原订单')
}

export async function preflightResource(snapshot: Snapshot, signal?: AbortSignal) {
  const query = new URLSearchParams({ channel: snapshot.channel, user_agent: PLATFORM_ID })
  if (snapshot.os) query.set('os', snapshot.os)
  if (snapshot.arch) query.set('arch', snapshot.arch)
  const result = await mirrorJson<{ version_name?: string }>(`resources/${encodeURIComponent(snapshot.rid)}/latest?${query}`, signal)
  if (!result.version_name) throw new Error('所选 RID 没有可用版本，请检查系统、架构与通道')
}

export async function redeem(order: Order, signal: AbortSignal, onProgress: (bytes: number, target: number) => void): Promise<number> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  const timeout = setTimeout(abort, 60_000)
  try {
    const { rid, os, arch, channel, downloadMiB } = order.snapshot
    const response = await fetch(previewRequestUrl(redeemUrl), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rid, os, arch, channel, bytes: downloadMiB * MIB, cdk: order.cdk }),
      signal: controller.signal, credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (!response.ok) {
      const failure = await response.json().catch(() => { throw new Error(nonJsonError(redeemUrl, response.status)) })
      throw new Error(failure.message || `首次下载失败（HTTP ${response.status}）`)
    }
    const target = Number(response.headers.get('X-Mirror-Target-Bytes'))
    if (!Number.isInteger(target) || target < MIB || target > 5 * MIB || !response.body) throw new Error('下载网关返回了无效的数据长度')
    const reader = response.body.getReader()
    let received = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > target) throw new Error('下载超过预期长度，已停止')
        onProgress(received, target)
        if (received === target) break
      }
    } finally { await reader.cancel().catch(() => {}) }
    if (received !== target) throw new Error('下载未达到目标长度，未录入卡券；请重试')
    return received
  } catch (error) {
    if (signal.aborted) throw new Error('操作已暂停')
    if (controller.signal.aborted) throw new Error('首次下载超时，请重试')
    if (error instanceof TypeError || (error instanceof Error && /network error|failed to fetch|load failed/i.test(error.message))) {
      throw new Error('首次下载连接中断，CDK 已保存；请继续处理当前订单，无需重新付款')
    }
    throw error
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}
