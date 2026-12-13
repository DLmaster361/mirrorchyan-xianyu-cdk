import type { CardKind } from '../types'

export function stockLines(content: string): string[] {
  return content.split(/\r?\n/).filter(line => line.trim().length > 0)
}

export type CdkStatus = { available: false } | { available: true; expiresAt: number; downloadAvailable: boolean; unavailableReason?: 'quota' | 'restricted' }

export async function insertCdk(content: string, cdk: string, kind: CardKind, query: (cdk: string) => Promise<CdkStatus>, now = Date.now): Promise<string> {
  const key = cdk.trim()
  if (!key || /[\r\n]/.test(key)) throw new Error('CDK 必须是单行非空内容')
  const lines = stockLines(content)
  if (lines.some(line => line.trim() === key)) throw new Error('卡券列表已存在此 CDK，但没有本工具的录入凭据；请人工核对，避免重复录入')
  const candidates = [...lines, ...Array<string>(kind === 'temporary' ? 5 : 1).fill(key)]
  return sortStock(candidates, query, now, key)
}

export async function reorderCdks(content: string, query: (cdk: string) => Promise<CdkStatus>, now = Date.now): Promise<string> {
  return sortStock(stockLines(content), query, now)
}

async function sortStock(candidates: string[], query: (cdk: string) => Promise<CdkStatus>, now: () => number, requiredKey?: string): Promise<string> {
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
  if (requiredKey && !usable(requiredKey)) throw new Error('新 CDK 不可用或已到期，本次未修改库存')
  return candidates.filter(line => usable(line.trim()))
    .sort((a, b) => {
      const first = statuses.get(a.trim())!
      const second = statuses.get(b.trim())!
      if (!first.available || !second.available) return 0
      return Number(second.downloadAvailable) - Number(first.downloadAvailable) || first.expiresAt - second.expiresAt
    })
    .join('\n')
}

export async function cdkFingerprint(cdk: string): Promise<string> {
  const bytes = new TextEncoder().encode(cdk.trim())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
