import type { CardKind } from '../types'

export function stockLines(content: string): string[] {
  return content.split(/\r?\n/).filter(line => line.trim().length > 0)
}

export function insertCdk(content: string, cdk: string, kind: CardKind): string {
  const key = cdk.trim()
  if (!key || /[\r\n]/.test(key)) throw new Error('CDK 必须是单行非空内容')
  const lines = stockLines(content)
  if (lines.some(line => line.trim() === key)) throw new Error('卡券列表已存在此 CDK，但没有本工具的录入凭据；请人工核对，避免重复录入')
  if (kind === 'exclusive') return [...lines, key].join('\n')
  const middle = Math.floor(lines.length / 2)
  return [...lines.slice(0, middle), key, key, ...lines.slice(middle), key, key, key].join('\n')
}

export async function cdkFingerprint(cdk: string): Promise<string> {
  const bytes = new TextEncoder().encode(cdk.trim())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
