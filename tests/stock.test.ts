import { describe, expect, it, vi } from 'vitest'
import { insertCdk, reorderCdks, type CdkStatus } from '../src/lib/stock'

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
  it('临时卡五行按剩余时间插入，并保留原卡密的重复行数', async () => {
    expect(await insertCdk('LONG\nSHORT\nLONG', 'NEW', 'temporary', query, now))
      .toBe(['SHORT', ...Array(5).fill('NEW'), 'LONG', 'LONG'].join('\n'))
  })
  it('独享卡只加一行，优先排列快到期的卡密', async () => {
    expect(await insertCdk('LONG\r\nSHORT\r\n', 'NEW', 'exclusive', query, now)).toBe('SHORT\nNEW\nLONG')
  })
  it('空列表仍写入五行同一 CDK，查询只执行一次', async () => {
    const lookup = vi.fn(query)
    expect(await insertCdk('', 'NEW', 'temporary', lookup, now)).toBe(Array(5).fill('NEW').join('\n'))
    expect(lookup).toHaveBeenCalledTimes(1)
  })
  it('下载可用性优先于剩余时间，次数耗尽卡全部放到最后且不删除', async () => {
    expect(await insertCdk('QUOTA_LONG\nQUOTA_SHORT\nLONG\nSHORT\nQUOTA_SHORT', 'NEW', 'exclusive', query, now))
      .toBe('SHORT\nNEW\nLONG\nQUOTA_SHORT\nQUOTA_SHORT\nQUOTA_LONG')
  })
  it('新 CDK 今日次数耗尽仍可入列，在不可下载组中按时间排序', async () => {
    expect(await insertCdk('QUOTA_LONG\nLONG', 'QUOTA_SHORT', 'temporary', query, now))
      .toBe(['LONG', ...Array(5).fill('QUOTA_SHORT'), 'QUOTA_LONG'].join('\n'))
  })
  it('清除已到期及官方确认不存在的行，不补回已经消耗的重复行', async () => {
    const lookup = vi.fn(query)
    expect(await insertCdk('EXPIRED\nSHORT\nMISSING\nEXPIRED', 'NEW', 'exclusive', lookup, now)).toBe('SHORT\nNEW')
    expect(lookup).toHaveBeenCalledTimes(4)
  })
  it('剩余时间相同时保留原行顺序与内容', async () => {
    expect(await insertCdk(' LONG \n\n SHORT \n', ' NEW ', 'exclusive', async () => states.NEW!, now)).toBe(' LONG \n SHORT \nNEW')
  })
  it('新 CDK 失效或在查询期间到期时拒绝入列', async () => {
    await expect(insertCdk('SHORT', 'MISSING', 'temporary', query, now)).rejects.toThrow('新 CDK 不可用')
    await expect(insertCdk('SHORT', 'NEW', 'temporary', query, () => 3000)).rejects.toThrow('新 CDK 不可用')
  })
  it('状态未知或到期时间缺失时失败，不生成缩减后的库存', async () => {
    await expect(insertCdk('LONG', 'NEW', 'temporary', async () => { throw new Error('查询失败') }, now)).rejects.toThrow('查询失败')
    await expect(insertCdk('LONG', 'NEW', 'temporary', async () => ({ available: true, expiresAt: NaN, downloadAvailable: true }), now)).rejects.toThrow('到期时间无效')
  })
  it('存在无凭据的相同卡密时拒绝再次录入', async () => {
    const lookup = vi.fn(query)
    await expect(insertCdk('SHORT\n NEW \nLONG', 'NEW', 'temporary', lookup, now)).rejects.toThrow('已存在')
    expect(lookup).not.toHaveBeenCalled()
  })
  it('拒绝空白和多行 CDK', async () => {
    await expect(insertCdk('', ' ', 'temporary', query)).rejects.toThrow()
    await expect(insertCdk('', 'A\nB', 'exclusive', query)).rejects.toThrow()
  })
})
