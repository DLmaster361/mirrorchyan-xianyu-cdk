import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XianyuClient, XianyuUnavailableError } from '../src/lib/xianyu'
import { cdkFingerprint } from '../src/lib/stock'
import { defaultSettings } from '../src/lib/storage'
import type { Card, Order } from '../src/types'

const order: Order = {
  id: 'test-order', createdAt: '2026-12-07T00:00:00Z', title: '月卡', amount: 690, payUrl: '', phase: 'importing',
  cdk: 'test-cdk-abcdefgh12345678', redeemedAt: '2026-12-07T00:01:00Z', events: [],
  snapshot: { xianyuUrl: 'https://xianyu.example.com', cardId: 7, cardName: '临时月卡', rid: 'Test', os: '', arch: '', channel: 'stable', downloadMiB: 2, plan: 'monthly', kind: 'temporary', payment: 'alipay' },
}

function setup(card: Card, failAfterWrite = false, expiry: Record<string, string | null> = {}, quotaExhausted: string[] = []) {
  let current = structuredClone(card)
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'https://desk.example.com')
    if (url.pathname.endsWith('/billing/order/query')) {
      const cdk = url.searchParams.get('cdk')
      if (expiry[cdk!] === null) return Response.json({ ec: 404, code: 21002 })
      return Response.json({ ec: 200, code: 0, data: { cdk, expired_at: expiry[cdk!] ?? (cdk === order.cdk ? '2031-01-01T00:00:00+08:00' : '2030-01-01T00:00:00+08:00') } })
    }
    if (url.pathname.endsWith('/latest')) {
      if (quotaExhausted.includes(url.searchParams.get('cdk')!)) return Response.json({ code: 7003 }, { status: 403 })
      return Response.json({ code: 0, data: { version_name: 'v1', url: 'https://mirrorchyan.com/api/resources/download/test' } })
    }
    if (init?.method === 'PUT') {
      const patch = JSON.parse(init.body as string)
      current = { ...current, ...patch }
      if (failAfterWrite) throw new TypeError('connection lost')
      return Response.json({ success: true, data: null })
    }
    return Response.json(current)
  })
  vi.stubGlobal('fetch', fetcher)
  const settings = { ...defaultSettings(), xianyuUrl: 'https://xianyu.example.com', accessToken: 'jwt' }
  return { client: new XianyuClient(settings), fetcher, get card() { return current } }
}

beforeEach(() => { vi.stubGlobal('localStorage', { setItem: vi.fn(), getItem: vi.fn() }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('闲鱼卡券写入与恢复', () => {
  it('容器启动时以独立刷新令牌建立会话，轮换后只调用注入的存储器', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, token: 'access', refresh_token: 'new' }))
      .mockResolvedValueOnce(Response.json({ id: 7, type: 'data', enabled: true }))
    vi.stubGlobal('fetch', fetcher)
    const store = vi.fn()
    const client = new XianyuClient({ ...defaultSettings(), xianyuUrl: order.snapshot.xianyuUrl, refreshToken: 'old' }, store)
    await client.card(7)
    expect(fetcher.mock.calls[0][0]).toMatch(/auth\/refresh$/)
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer access')
    expect(store).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'new' }))
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })

  it('仅重排现有库存，不新增卡密或修改录入凭据', async () => {
    const markers = { original: { orderId: 'old', rows: 5, kind: 'temporary' as const, at: order.createdAt } }
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'QUOTA\nLONG\nSHORT\nQUOTA', mirrorchyan_imports: markers }, false, { LONG: '2032-01-01T00:00:00+08:00' }, ['QUOTA'])
    expect(await mock.client.reorderCard(7, order.snapshot)).toMatchObject({ outcome: 'updated', keys: 3, downloadableKeys: 2, quotaKeys: 1, quotaRows: 2, restrictedKeys: 0, removedRows: 0 })
    expect(mock.card.data_content).toBe('SHORT\nLONG\nQUOTA\nQUOTA')
    expect(mock.card.mirrorchyan_imports).toEqual(markers)
    const write = mock.fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(Object.keys(JSON.parse(write![1]!.body as string))).toEqual(['data_content'])
    expect(mock.fetcher.mock.calls.some(([input]) => String(input).includes('/download/'))).toBe(false)
  })
  it('库存顺序未变或为空时不发送 PUT', async () => {
    for (const content of ['', 'A\nB\nB']) {
      const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: content })
      expect(await mock.client.reorderCard(7, order.snapshot)).toMatchObject({ outcome: 'unchanged', keys: content ? 2 : 0, quotaKeys: 0 })
      expect(mock.fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    }
  })
  it('排序查询期间发货导致库存变化时不覆盖', async () => {
    const card = { id: 7, name: '库存', type: 'data', enabled: true, data_content: 'B\nA' }
    const mock = setup(card, false, { B: '2032-01-01T00:00:00+08:00' })
    mock.fetcher.mockImplementationOnce(async () => Response.json({ ...card, data_content: 'B\nA\nA' }))
    await expect(mock.client.reorderCard(7, order.snapshot)).rejects.toThrow('发生变化')
    expect(mock.fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })
  it('排序查询失败保留全部原库存，不写入', async () => {
    const card = { id: 7, name: '库存', type: 'data', enabled: true, data_content: 'B\nA' }
    const mock = setup(card)
    mock.fetcher.mockResolvedValueOnce(Response.json(card)).mockRejectedValueOnce(new TypeError('network failure'))
    await expect(mock.client.reorderCard(7, order.snapshot)).rejects.toThrow('状态查询失败')
    expect(mock.card.data_content).toBe('B\nA')
    expect(mock.fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })
  it('读取卡券遇到过期访问令牌时自动刷新，再确认连接成功', async () => {
    const settings = { ...defaultSettings(), xianyuUrl: 'https://xianyu.example.com', accessToken: 'expired-access', refreshToken: 'saved-refresh' }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: false, message: '登录已失效' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ success: true, token: 'new-access', refresh_token: 'new-refresh' }))
      .mockResolvedValueOnce(Response.json({ list: [{ id: 7, name: '库存', type: 'data', enabled: true }] }))
    vi.stubGlobal('fetch', fetcher)
    expect(await new XianyuClient(settings).cards()).toHaveLength(1)
    expect(fetcher.mock.calls[1][0]).toBe('https://xianyu.example.com/api/v1/auth/refresh')
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer saved-refresh')
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).get('Authorization')).toBe('Bearer new-access')
    expect(settings.accessToken).toBe('new-access')
    expect(settings.refreshToken).toBe('new-refresh')
  })
  it('只更新库存内容与凭据，保留卡券配置', async () => {
    const mock = setup({ id: 7, name: '原名', type: 'data', enabled: true, data_content: 'A\nB\nC\nD' })
    expect(await mock.client.importCdk(order)).toBe('inserted')
    expect(mock.card.name).toBe('原名')
    expect(mock.card.data_content).toBe(`A\nB\nC\nD\n${Array(5).fill(order.cdk).join('\n')}`)
    const write = mock.fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(Object.keys(JSON.parse(write![1]!.body as string)).sort()).toEqual(['data_content', 'mirrorchyan_imports'])
    expect(write![1]!.headers).toBeInstanceOf(Headers)
    expect(new Headers(write![1]!.headers).get('Authorization')).toBe('Bearer jwt')
  })
  it('网络在服务器写入后断开，重试根据凭据避免重复录入', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'A\nB' }, true)
    await expect(mock.client.importCdk(order)).rejects.toThrow('连接失败')
    expect(await mock.client.importCdk(order)).toBe('existing')
    expect(mock.fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
  })
  it('查询现有卡密，清理失效行并排序，保留剩余重复行和录入凭据', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'LONG\nEXPIRED\nSHORT\nMISSING\nLONG' }, false, {
      LONG: '2032-01-01T00:00:00+08:00', EXPIRED: '2020-01-01T00:00:00+08:00', MISSING: null,
    })
    expect(await mock.client.importCdk(order)).toBe('inserted')
    expect(mock.card.data_content).toBe(['SHORT', ...Array(5).fill(order.cdk), 'LONG', 'LONG'].join('\n'))
    expect(mock.card.mirrorchyan_imports?.[await cdkFingerprint(order.cdk!)]?.rows).toBe(5)
    expect(mock.fetcher.mock.calls.filter(([input]) => String(input).includes('/billing/order/query?'))).toHaveLength(5)
  })
  it('新卡已到期时保持所有原库存，不清理或写入', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'A\nB' }, false, { [order.cdk!]: '2020-01-01T00:00:00+08:00' })
    await expect(mock.client.importCdk(order)).rejects.toThrow('新 CDK 不可用')
    expect(mock.card.data_content).toBe('A\nB')
    expect(mock.fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
  })
  it('先按下载可用性分组再按有效期排序，次数耗尽的重复行全部保留在末尾', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'QUOTA\nLONG\nQUOTA' }, false, {
      QUOTA: '2029-01-01T00:00:00+08:00', LONG: '2032-01-01T00:00:00+08:00',
    }, ['QUOTA'])
    await mock.client.importCdk(order)
    expect(mock.card.data_content).toBe([...Array(5).fill(order.cdk), 'LONG', 'QUOTA', 'QUOTA'].join('\n'))
    const updates = mock.fetcher.mock.calls.filter(([input]) => String(input).includes('/latest?'))
    expect(updates).toHaveLength(3)
    expect(mock.fetcher.mock.calls.some(([input]) => String(input).includes('/download/'))).toBe(false)
  })
  it('已经消耗的 CDK 仍通过持久凭据阻止重新补入', async () => {
    const fingerprint = await cdkFingerprint(order.cdk!)
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: '', mirrorchyan_imports: { [fingerprint]: { orderId: order.id, rows: 5, kind: 'temporary', at: order.createdAt } } })
    expect(await mock.client.importCdk(order)).toBe('existing')
    expect(mock.fetcher).toHaveBeenCalledTimes(1)
  })
  it('未核销不允许入库', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true })
    await expect(mock.client.importCdk({ ...order, redeemedAt: undefined })).rejects.toThrow('首次下载')
    expect(mock.fetcher).not.toHaveBeenCalled()
  })
  it('不向订单快照之外的系统录入', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true })
    await expect(mock.client.importCdk({ ...order, snapshot: { ...order.snapshot, xianyuUrl: 'https://other.example.com' } })).rejects.toThrow('地址')
    expect(mock.fetcher).not.toHaveBeenCalled()
  })
  it('读取两次期间库存变化时拒绝覆盖', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'A\nB' })
    mock.fetcher.mockResolvedValueOnce(Response.json({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'A\nB\nC' }))
    await expect(mock.client.importCdk(order)).rejects.toThrow('发生变化')
    expect(mock.fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
  })
  it('状态查询网络失败不会按闲鱼不可用跳过，也不写入库存', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true, data_content: 'A\nB' })
    mock.fetcher.mockResolvedValueOnce(Response.json(mock.card)).mockRejectedValueOnce(new TypeError('network unavailable'))
    const error = await mock.client.importCdk(order).catch(error => error)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(XianyuUnavailableError)
    expect(mock.fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
    expect(mock.card.data_content).toBe('A\nB')
  })
  it('首次读取断网属于闲鱼不可用，未发起任何写入', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true })
    mock.fetcher.mockRejectedValueOnce(new TypeError('network unavailable'))
    await expect(mock.client.importCdk(order)).rejects.toMatchObject({ uncertain: false })
    expect(mock.fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
  })
  it('写入后断网标记为录入结果不确定', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true }, true)
    await expect(mock.client.importCdk(order)).rejects.toMatchObject({ uncertain: true })
  })
  it('服务返回业务认证失效时归类为不可用', async () => {
    const mock = setup({ id: 7, name: '库存', type: 'data', enabled: true })
    mock.fetcher.mockResolvedValueOnce(Response.json({ success: false, message: '登录已失效' }))
    await expect(mock.client.importCdk(order)).rejects.toBeInstanceOf(XianyuUnavailableError)
  })
})
