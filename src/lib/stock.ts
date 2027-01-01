import type { CardKind } from '../types'

export function stockLines(content: string): string[] {
  return content.split(/\r?\n/).filter(line => line.trim().length > 0)
}

export function appendCdk(content: string, cdk: string, kind: CardKind): string {
  return appendCdks(content, [cdk], kind)
}

export function appendCdks(content: string, cdks: string[], kind: CardKind): string {
  const existing = new Set(stockLines(content).map(line => line.trim()))
  const rows = cdks.flatMap(cdk => {
    const key = cdk.trim()
    if (!key || /[\r\n]/.test(cdk)) throw new Error('CDK 必须是单行非空内容')
    if (existing.has(key)) throw new Error('卡券列表已存在此 CDK，但没有本工具的录入凭据；请人工核对，避免重复录入')
    existing.add(key)
    return Array<string>(kind === 'temporary' ? 5 : 1).fill(key)
  })
  return content + (content && !content.endsWith('\n') ? '\n' : '') + rows.join('\n')
}

export async function cdkFingerprint(cdk: string): Promise<string> {
  const bytes = new TextEncoder().encode(cdk.trim())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
