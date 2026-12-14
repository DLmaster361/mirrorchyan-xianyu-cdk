import { describe, expect, it, vi } from 'vitest'
import { appendCdk } from '../src/lib/stock'
import { reorderCdks, type CdkStatus } from '../scheduler/stock'

const now = () => 1000
const states: Record<string, CdkStatus> = {
  SHORT: { available: true, expiresAt: 2000, downloadAvailable: true }, NEW: { available: true, expiresAt: 3000, downloadAvailable: true },
  LONG: { available: true, expiresAt: 4000, downloadAvailable: true }, EXPIRED: { available: true, expiresAt: 1000, downloadAvailable: false }, MISSING: { available: false },
  QUOTA_SHORT: { available: true, expiresAt: 1500, downloadAvailable: false }, QUOTA_LONG: { available: true, expiresAt: 5000, downloadAvailable: false },
}
const query = async (cdk: string) => states[cdk]!

describe('CDK 库存规则', () => {
  it('只重排现有行，保留次数耗尽的重复行，不增加新卡密', async () => {
    expect(await reorderCdks('QUOTA_SHORT\nLONG\nEXPIRED\nSHORT\nQUOTA_SHORT', query, now)).toBe('SHORT\nLONG\nQUOTA_SHORT\nQUOTA_SHORT')
    expect(await reorderCdks('', query, now)).toBe('')
  })
  it('每日下载次数恢复后可以重新进入可下载组', async () => {
    const content = 'LONG\nQUOTA_SHORT'
    expect(await reorderCdks(content, query, now)).toBe(content)
    expect(await reorderCdks(content, async cdk => ({ ...states[cdk]!, downloadAvailable: true }) as CdkStatus, now)).toBe('QUOTA_SHORT\nLONG')
  })
  it('追加保留原始库存内容和顺序', () => {
    expect(appendCdk('LONG\r\nSHORT\r\n', 'NEW', 'exclusive')).toBe('LONG\r\nSHORT\r\nNEW')
    expect(appendCdk('LONG\nSHORT', 'NEW', 'temporary')).toBe(['LONG', 'SHORT', ...Array(5).fill('NEW')].join('\n'))
    expect(appendCdk('', 'NEW', 'temporary')).toBe(Array(5).fill('NEW').join('\n'))
  })
  it('拒绝重复、空白和多行 CDK', () => {
    for (const key of [' NEW ', '  ', 'A\nB', 'A\r']) expect(() => appendCdk('A\nNEW', key, 'exclusive')).toThrow()
  })
  it('容器清除无效行，下载可用性优先，同一码只查一次', async () => {
    const lookup = vi.fn(query)
    expect(await reorderCdks('QUOTA_LONG\nSHORT\nEXPIRED\nMISSING\nSHORT\nLONG\nQUOTA_SHORT', lookup, now))
      .toBe('SHORT\nSHORT\nLONG\nQUOTA_SHORT\nQUOTA_LONG')
    expect(lookup).toHaveBeenCalledTimes(6)
  })
  it('状态未知或到期时间缺失时失败，不生成缩减后的库存', async () => {
    await expect(reorderCdks('LONG', async () => { throw new Error('查询失败') }, now)).rejects.toThrow('查询失败')
    await expect(reorderCdks('LONG', async () => ({ available: true, expiresAt: NaN, downloadAvailable: true }), now)).rejects.toThrow('到期时间无效')
  })
})
