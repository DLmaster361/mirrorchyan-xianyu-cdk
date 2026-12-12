import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryCdk } from '../src/lib/mirror'

const cdk = 'test-cdk-abcdefgh12345678'
afterEach(() => vi.unstubAllGlobals())

function respond(data: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data, { status }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('官方 CDK 可用状态', () => {
  it('按 CDK 查询并将官方无时区时间按北京时间解析', async () => {
    const fetcher = respond({ code: 0, ec: 200, data: { cdk, expired_at: '2027-01-07T13:57:41' } })
    expect(await queryCdk(cdk)).toEqual({ available: true, expiresAt: Date.parse('2027-01-07T13:57:41+08:00') })
    expect(String(fetcher.mock.calls[0][0])).toContain(`billing/order/query?cdk=${cdk}`)
    expect(fetcher.mock.calls[0][1]?.cache).toBe('no-store')
  })
  it('兼容 ec 成功响应及带时区时间', async () => {
    respond({ ec: 200, data: { cdk, expired_at: '2027-01-07T05:57:41Z' } })
    expect((await queryCdk(cdk)).expiresAt).toBe(Date.parse('2027-01-07T13:57:41+08:00'))
  })
  it('只有官方明确查无此卡时标记不可用', async () => {
    respond({ code: 21002, ec: 404, msg: 'order not found' })
    expect(await queryCdk(cdk)).toEqual({ available: false })
  })
  it('其他业务失败不当成失效卡，也不回显 CDK', async () => {
    respond({ code: 50000, ec: 500, msg: `error ${cdk}` })
    await expect(queryCdk(cdk)).rejects.toThrow('本次未修改库存')
    await expect(queryCdk(cdk)).rejects.not.toThrow(cdk)
  })
  it.each([
    { cdk, expired_at: 'invalid' }, { cdk }, { cdk: 'different', expired_at: '2027-01-07T00:00:00Z' }, undefined,
  ])('拒绝不完整或不匹配的成功响应 %#', async data => {
    respond({ code: 0, data })
    await expect(queryCdk(cdk)).rejects.toThrow('本次未修改库存')
  })
  it('网关鉴权或上游 HTTP 故障不会被判定为卡密不存在', async () => {
    respond({ code: 21002, ec: 404 }, 503)
    await expect(queryCdk(cdk)).rejects.toThrow('本次未修改库存')
  })
})
