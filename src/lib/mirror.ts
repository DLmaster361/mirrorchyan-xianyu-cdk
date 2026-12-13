import type { Order, Plan, PlanDetail, Payment, Snapshot } from '../types'
import { MIB } from '../types'
import { requestJson } from './http'
import { nonJsonError, previewRequestUrl } from './preview'
import { resolvePaymentUrl } from './payment'
import { PLATFORM_ID } from './platform'
import type { CdkStatus } from './stock'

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

export async function createPayment(plan: PlanDetail, payment: Payment, signal?: AbortSignal) {
  const planId = payment === 'alipay' ? plan.alipay_id : plan.weixin_id
  if (!planId) throw new Error('该套餐暂不支持所选支付方式')
  const query = new URLSearchParams({ plan_id: planId, source: PLATFORM_ID })
  const result = await mirrorJson<{ custom_order_id: string; pay_url?: string; html?: string; amount: number; title: string }>(
    `billing/order/${payment}/create?${query}`, signal,
  )
  if (!result.custom_order_id) throw new Error('支付接口没有返回订单号，请到官方查询订单后再继续')
  return { ...result, pay_url: resolvePaymentUrl(result) }
}

export async function queryPayment(id: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ custom_order_id: id })
  const result = await requestJson<MirrorResult<{ cdk?: string; expired_at?: string }>>(`${base}/api/billing/order/query?${query}`, { signal })
  if (result.code !== 0 || !result.data?.cdk?.trim()) return null
  return { cdk: result.data.cdk.trim(), expiresAt: result.data.expired_at }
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
