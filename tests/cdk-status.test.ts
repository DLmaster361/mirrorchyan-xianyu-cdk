import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryCdk } from '../src/lib/mirror'

const cdk = 'test-cdk-abcdefgh12345678'
const snapshot = { rid: 'Test', os: 'win', arch: 'x64', channel: 'stable' }
const lookup = () => queryCdk(cdk, snapshot)
afterEach(() => vi.unstubAllGlobals())

function respond(data: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data, { status }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('官方 CDK 可用状态', () => {
  it('按 CDK 查询并将官方无时区时间按北京时间解析', async () => {
    const fetcher = respond({ code: 0, ec: 200, data: { cdk, expired_at: '2027-01-07T13:57:41' } })
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, ec: 200, data: { cdk, expired_at: '2027-01-07T13:57:41' } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { version_name: 'v1', url: 'https://mirrorchyan.com/download/test' } }))
    expect(await lookup()).toEqual({ available: true, expiresAt: Date.parse('2027-01-07T13:57:41+08:00'), downloadAvailable: true })
    expect(String(fetcher.mock.calls[0][0])).toContain(`billing/order/query?cdk=${cdk}`)
    expect(fetcher.mock.calls[0][1]?.cache).toBe('no-store')
    const url = new URL(String(fetcher.mock.calls[1][0]), 'https://desk.example')
    expect(url.pathname).toBe('/bridge/mirror/api/resources/Test/latest')
    expect(Object.fromEntries(url.searchParams)).toEqual({ cdk, os: 'win', arch: 'x64', channel: 'stable', user_agent: 'mirrorchyan-xianyu-cdk' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('兼容 ec 成功响应及带时区时间', async () => {
    const fetcher = respond({ ec: 200, data: { cdk, expired_at: '2027-01-07T05:57:41Z' } })
    fetcher.mockResolvedValueOnce(Response.json({ ec: 200, data: { cdk, expired_at: '2027-01-07T05:57:41Z' } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { version_name: 'v1', url: 'https://mirrorchyan.com/download/test' } }))
    expect(await lookup()).toMatchObject({ expiresAt: Date.parse('2027-01-07T13:57:41+08:00') })
  })
  it('只有官方明确查无此卡时标记不可用', async () => {
    respond({ code: 21002, ec: 404, msg: 'order not found' })
    expect(await lookup()).toEqual({ available: false })
  })
  it('其他业务失败不当成失效卡，也不回显 CDK', async () => {
    respond({ code: 50000, ec: 500, msg: `error ${cdk}` })
    await expect(lookup()).rejects.toThrow('本次未修改库存')
    await expect(lookup()).rejects.not.toThrow(cdk)
  })
  it.each([
    { cdk, expired_at: 'invalid' }, { cdk }, { cdk: 'different', expired_at: '2027-01-07T00:00:00Z' }, undefined,
  ])('拒绝不完整或不匹配的成功响应 %#', async data => {
    respond({ code: 0, data })
    await expect(lookup()).rejects.toThrow('本次未修改库存')
  })
  it('网关鉴权或上游 HTTP 故障不会被判定为卡密不存在', async () => {
    respond({ code: 21002, ec: 404 }, 503)
    await expect(lookup()).rejects.toThrow('本次未修改库存')
  })
  it('已到期时不继续查询资源接口', async () => {
    const fetcher = respond({ code: 0, data: { cdk, expired_at: '2020-01-01T00:00:00Z' } })
    expect(await lookup()).toEqual({ available: false })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each([7003, 7004, 7005, 8009])('资源接口拒绝下载 %i 时保留卡密并标记不能下载', async code => {
    const fetcher = respond({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } })
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } }))
      .mockResolvedValueOnce(Response.json({ code }, { status: 403 }))
    expect(await lookup()).toMatchObject({ available: true, downloadAvailable: false })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each([7001, 7002])('资源接口明确失效 %i 时标记失效', async code => {
    const fetcher = respond({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } })
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } }))
      .mockResolvedValueOnce(Response.json({ code }, { status: 403 }))
    expect(await lookup()).toEqual({ available: false })
  })
  it.each([
    { code: 8001 }, { code: -1 }, { code: 0, data: {} }, { code: 0, data: { version_name: 'v1' } },
  ])('资源状态未知时暂停，不把故障当成无次数 %#', async data => {
    const fetcher = respond({})
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } }))
      .mockResolvedValueOnce(Response.json(data))
    await expect(lookup()).rejects.toThrow('本次未修改库存')
  })
  it('上游 503 即使带有 7003 也不标记为次数耗尽', async () => {
    const fetcher = respond({})
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, data: { cdk, expired_at: '2027-01-07T00:00:00Z' } }))
      .mockResolvedValueOnce(Response.json({ code: 7003 }, { status: 503 }))
    await expect(lookup()).rejects.toThrow('本次未修改库存')
  })
})
