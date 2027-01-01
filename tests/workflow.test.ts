import { createRenderer, defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesk } from '../src/composables/useDesk'
import { BATCH_KEY, defaultSettings, ORDERS_KEY, SETTINGS_KEY } from '../src/lib/storage'
import { MIB } from '../src/types'
import { XianyuUnavailableError } from '../src/lib/xianyu'
import { findCdkOrders } from '../src/lib/cdks'

const mocks = vi.hoisted(() => ({
  preflightProject: vi.fn(), checkInBulk: vi.fn(),
  createPayment: vi.fn(), loadPlan: vi.fn(), loadPlans: vi.fn(), preflightResource: vi.fn(), queryPayment: vi.fn(), redeem: vi.fn(),
  cards: vi.fn(), card: vi.fn(), importCdk: vi.fn(), login: vi.fn(),
  trackOrder: vi.fn(),
}))
vi.mock('../src/lib/mirror', () => mocks)
vi.mock('../src/lib/telemetry', () => ({ trackOrder: mocks.trackOrder }))
vi.mock('../src/lib/xianyu', async importOriginal => ({ ...(await importOriginal<object>()), XianyuClient: class {
  cards = mocks.cards
  card = mocks.card
  importCdk = mocks.importCdk
  login = mocks.login
} }))

const renderer = createRenderer({
  patchProp() {}, insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null,
})
let unmount: (() => void) | undefined
let stored: Map<string, string>

function mountDesk() {
  let desk!: ReturnType<typeof useDesk>
  const app = renderer.createApp(defineComponent({ setup() { desk = useDesk(); return () => null } }))
  app.mount({})
  unmount = () => app.unmount()
  return desk
}

async function readyDesk() {
  const desk = mountDesk()
  await desk.connect()
  await desk.refreshPlans()
  return desk
}

const issued = (count: number, prefix = 'key') => ({
  items: Array.from({ length: count }, (_, i) => ({
    cdk: prefix + i, expiresAt: '2099-01-01T00:00:00Z', blocked: false, transferred: false,
  })),
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  const settings = { ...defaultSettings(), xianyuUrl: 'https://xianyu.example.com', accessToken: 'jwt', rid: 'Example', targets: { 'monthly:temporary': '7' } }
  stored = new Map([[SETTINGS_KEY, JSON.stringify(settings)]])
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, callback: (lock: object) => Promise<void>) => callback({}) } })
  mocks.cards.mockResolvedValue([{ id: 7, name: '临时月卡', type: 'data', enabled: true }])
  mocks.card.mockResolvedValue({ id: 7, name: '临时月卡', type: 'data', enabled: true, data_content: '' })
  mocks.loadPlans.mockResolvedValue([{ plan_id: 'gametools_monthly', title: '月卡', price: '6.9' }])
  mocks.loadPlan.mockResolvedValue({ title: '月卡', price: '6.9', alipay_id: 'alipay_monthly', weixin_id: 'weixin_monthly' })
  let orderNumber = 0
  mocks.createPayment.mockImplementation(async (_plan, _payment, _signal, count = 1) => ({ custom_order_id: `order-${++orderNumber}`, pay_url: `https://pay.example.com/code-${orderNumber}`, amount: 690 * count, title: '月卡' }))
  mocks.preflightResource.mockResolvedValue(undefined)
  mocks.queryPayment.mockImplementation(async (id: string, _signal: AbortSignal, count = 1) => count > 1
    ? issued(count, id + '-')
    : { cdk: 'abcdefghijklmnopqrstuvwx', expiresAt: '2027-01-07T00:00:00Z' })
  mocks.redeem.mockResolvedValue(2 * MIB)
  mocks.importCdk.mockResolvedValue('inserted')
})
afterEach(() => { unmount?.(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('购买到入库流程', () => {
  it('只在真实创建订单和首次确认付款时上报对应事件，恢复不重复上报', async () => {
    mocks.importCdk.mockRejectedValueOnce(new Error('库存变化')).mockResolvedValue('inserted')
    const desk = await readyDesk()
    await desk.startOrder()
    expect(mocks.trackOrder.mock.calls.map(([event]) => event)).toEqual(['order_create'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(mocks.trackOrder.mock.calls.map(([event]) => event)).toEqual(['order_create', 'pay_success'])
    await desk.resume()
    expect(mocks.trackOrder).toHaveBeenCalledTimes(2)
  })
  it('只有付款确认、时长步骤与首次下载完成后才录入', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    expect(desk.active.value?.phase).toBe('waiting')
    expect(desk.active.value?.amount).toBe(690)
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('done')
    expect(desk.active.value?.rewardAcknowledged).toBe(true)
    expect(desk.active.value?.redeemedAt).toBeTruthy()
    expect(desk.active.value?.importedAt).toBeTruthy()
    expect(mocks.redeem.mock.invocationCallOrder[0]).toBeLessThan(mocks.importCdk.mock.invocationCallOrder[0])
    const persisted = JSON.parse(stored.get(ORDERS_KEY)!)
    expect(persisted[0].phase).toBe('done')
  })
  it('未付款会继续查询，绝不核销或入库', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(6000)
    expect(mocks.queryPayment).toHaveBeenCalledTimes(3)
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    desk.pause()
    await vi.advanceTimersByTimeAsync(4000)
    expect(mocks.queryPayment).toHaveBeenCalledTimes(3)
  })
  it('下载失败不入库，保留付款后的 CDK 等待重试', async () => {
    mocks.redeem.mockRejectedValue(new Error('下载中断'))
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('error')
    expect(desk.active.value?.cdk).toBeTruthy()
    expect(desk.active.value?.redeemedAt).toBeUndefined()
    expect(mocks.importCdk).not.toHaveBeenCalled()
  })
  it('入库失败后恢复跳过已经完成的首次下载', async () => {
    mocks.importCdk.mockRejectedValueOnce(new Error('闲鱼连接失败')).mockResolvedValueOnce('inserted')
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('error')
    expect(desk.active.value?.redeemedAt).toBeTruthy()
    await desk.resume()
    expect(desk.active.value?.phase).toBe('done')
    expect(mocks.redeem).toHaveBeenCalledTimes(1)
    expect(mocks.importCdk).toHaveBeenCalledTimes(2)
  })
  it('创建订单后修改设置不会改变该订单的 RID 和卡券目标', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    desk.settings.rid = 'Other'
    desk.target.value = '99'
    desk.kind.value = 'exclusive'
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.snapshot.rid).toBe('Example')
    expect(desk.active.value?.snapshot.cardId).toBe(7)
    expect(desk.active.value?.snapshot.kind).toBe('temporary')
  })
  it('RID 预检失败不会创建付费订单', async () => {
    mocks.preflightResource.mockRejectedValue(new Error('平台不存在'))
    const desk = await readyDesk()
    await desk.startOrder()
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(mocks.trackOrder).not.toHaveBeenCalled()
    expect(desk.orders.value).toHaveLength(0)
    expect(desk.notice.value).toContain('平台不存在')
  })
  it('未完成订单会阻止意外重复创建订单', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    await desk.startOrder()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(desk.notice.value).toContain('现有订单')
  })
})

describe('指定次数循环补货', () => {
  it('补货期间更新当前二维码，暂停或结束后停止，且不创建重复订单', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    await desk.startOrder()
    const initial = desk.paymentRefreshVersion.value
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.paymentRefreshVersion.value).toBe(initial + 2)
    const paused = desk.paymentRefreshVersion.value
    desk.pause()
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.paymentRefreshVersion.value).toBe(paused)
    await desk.resumeBatch()
    expect(desk.paymentRefreshVersion.value).toBe(paused + 1)
    desk.stopBatch()
    const stopped = desk.paymentRefreshVersion.value
    await vi.advanceTimersByTimeAsync(6000)
    expect(desk.paymentRefreshVersion.value).toBe(stopped)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(desk.active.value?.id).toBe('order-1')
  })

  it('补货完成后停止自动更新二维码', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    const completed = desk.paymentRefreshVersion.value
    expect(desk.batch.value?.status).toBe('done')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(desk.paymentRefreshVersion.value).toBe(completed)
    expect(mocks.queryPayment).toHaveBeenCalledTimes(1)
  })

  it('每单入库后才创建下一单，达到次数后停止', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 600
    await desk.startOrder()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    for (let completed = 1; completed <= 3; completed++) {
      await vi.advanceTimersByTimeAsync(2000)
      expect(desk.batchCompleted.value).toBe(completed * 200)
      expect(mocks.createPayment).toHaveBeenCalledTimes(Math.min(completed + 1, 3))
    }
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.orders.value).toHaveLength(3)
    expect(mocks.importCdk).toHaveBeenCalledTimes(3)
    expect(mocks.importCdk.mock.invocationCallOrder[0]).toBeLessThan(mocks.createPayment.mock.invocationCallOrder[1])
    expect(mocks.importCdk.mock.invocationCallOrder[1]).toBeLessThan(mocks.createPayment.mock.invocationCallOrder[2])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.createPayment).toHaveBeenCalledTimes(3)
    expect(JSON.parse(stored.get(BATCH_KEY)!)).toMatchObject({ total: 600, status: 'done' })
  })

  it('循环中的后续订单固定使用开始时的选项', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 400
    await desk.startOrder()
    desk.settings.rid = 'Other'
    desk.target.value = '99'
    desk.plan.value = 'annual'
    desk.kind.value = 'exclusive'
    desk.payment.value = 'weixin'
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.id).toBe('order-2')
    expect(desk.active.value?.snapshot).toMatchObject({ rid: 'Example', cardId: 7, plan: 'monthly', kind: 'temporary', payment: 'alipay' })
    expect(mocks.loadPlan).toHaveBeenLastCalledWith('gametools_monthly', expect.any(AbortSignal))
  })

  it('第二单入库失败会暂停，恢复该单后继续剩余次数', async () => {
    mocks.importCdk.mockResolvedValueOnce('inserted').mockRejectedValueOnce(new Error('写入失败')).mockResolvedValue('inserted')
    const desk = await readyDesk()
    desk.repeatCount.value = 600
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(200)
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(6000)
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    await desk.resumeBatch()
    expect(desk.batchCompleted.value).toBe(400)
    expect(desk.active.value?.id).toBe('order-3')
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('done')
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(3)
    expect(mocks.redeem).not.toHaveBeenCalled()
  })

  it('等待付款时暂停与恢复不会重建已有订单', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 400
    await desk.startOrder()
    desk.pause()
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.active.value?.phase).toBe('paused')
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.queryPayment).not.toHaveBeenCalled()
    await desk.resumeBatch()
    expect(desk.batchCompleted.value).toBe(200)
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
  })

  it('入库请求期间暂停，保存该单成功结果但不生成下一单', async () => {
    let finishImport!: (result: string) => void
    mocks.importCdk.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve }))
    const desk = await readyDesk()
    desk.repeatCount.value = 400
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('importing')
    desk.pause()
    finishImport('inserted')
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(200)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    await desk.resumeBatch()
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.importCdk).toHaveBeenCalledTimes(1)
  })

  it('下单请求期间暂停仍保存已返回订单，恢复时先查询它', async () => {
    let finishCreate!: (value: object) => void
    mocks.createPayment.mockImplementationOnce(() => new Promise(resolve => { finishCreate = resolve }))
    const desk = await readyDesk()
    const pending = desk.startOrder()
    await vi.advanceTimersByTimeAsync(0)
    desk.pause()
    finishCreate({ custom_order_id: 'order-first', pay_url: 'https://pay.example.com/first', amount: 690, title: '月卡' })
    await pending
    expect(desk.active.value?.id).toBe('order-first')
    expect(desk.active.value?.phase).toBe('paused')
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.queryPayment).not.toHaveBeenCalled()
    await desk.resumeBatch()
    expect(mocks.queryPayment).toHaveBeenCalledWith('order-first', expect.any(AbortSignal))
  })

  it('后续订单预检失败时暂停，恢复后只创建尚未创建的订单', async () => {
    mocks.preflightProject.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('项目不可用')).mockResolvedValue(undefined)
    const desk = await readyDesk()
    desk.repeatCount.value = 400
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batchCompleted.value).toBe(200)
    expect(desk.batch.value?.status).toBe('paused')
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    await desk.resumeBatch()
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    expect(desk.active.value?.phase).toBe('waiting')
  })

  it('刷新后保留次数与进度，手动恢复后完成剩余订单', async () => {
    const original = await readyDesk()
    original.payment.value = 'weixin'
    original.repeatCount.value = 600
    await original.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    unmount?.()
    const restored = await readyDesk()
    expect(restored.batch.value?.status).toBe('paused')
    expect(restored.batchCompleted.value).toBe(200)
    expect(restored.repeatCount.value).toBe(600)
    expect(restored.payment.value).toBe('weixin')
    expect(restored.active.value?.phase).toBe('paused')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    expect(mocks.importCdk).toHaveBeenCalledTimes(1)
    await restored.resumeBatch()
    await vi.advanceTimersByTimeAsync(2000)
    expect(restored.batch.value?.status).toBe('done')
    expect(mocks.createPayment).toHaveBeenCalledTimes(3)
    expect(mocks.importCdk).toHaveBeenCalledTimes(3)
  })

  it('结束循环后恢复旧订单不会继续旧循环', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 600
    await desk.startOrder()
    desk.stopBatch()
    expect(desk.batch.value?.status).toBe('stopped')
    await desk.resume()
    expect(desk.active.value?.phase).toBe('done')
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })

  it('非整数或越界次数不创建订单', async () => {
    const desk = await readyDesk()
    for (const count of [0, -1, 1.5, 1001, NaN, Infinity]) {
      desk.repeatCount.value = count
      await desk.startOrder()
      expect(desk.notice.value).toContain('1–1000')
    }
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(desk.batch.value).toBeNull()
  })

  it('循环运行时查看历史订单不会改变当前付款单', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 400
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    desk.selectOrder(desk.orders.value[1])
    expect(desk.active.value?.id).toBe('order-2')
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batchCompleted.value).toBe(400)
  })

  it('付款等待超时会暂停整个循环', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    desk.repeatCount.value = 2
    await desk.startOrder()
    vi.setSystemTime(Date.now() + 41 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.active.value?.phase).toBe('paused')
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })
})

it('网页连接闲鱼后只负责补货，没有整理任务和按钮入口', async () => {
  const desk = await readyDesk()
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(desk).not.toHaveProperty('sortStockNow')
  expect(mocks.card).not.toHaveBeenCalled()
  expect(mocks.importCdk).not.toHaveBeenCalled()
})

describe('闲鱼可选与本地 CDK 查询', () => {
  it('进入页面自动读取已配置系统的卡券，不必再次手动连接', async () => {
    const desk = mountDesk()
    expect(desk.connecting.value).toBe(true)
    expect(desk.connectionLabel.value).toBe('连接中')
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.cards).toHaveBeenCalledTimes(1)
    expect(mocks.login).not.toHaveBeenCalled()
    expect(desk.connected.value).toBe(true)
    expect(desk.connectionLabel.value).toBe('已连接')
    expect(desk.cards.value).toHaveLength(1)
  })

  it('自动连接和手动连接共用同一请求，连接期间不创建订单', async () => {
    let finish!: (cards: object[]) => void
    mocks.cards.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const desk = mountDesk()
    const pending = desk.connect()
    await vi.advanceTimersByTimeAsync(0)
    await desk.startOrder()
    expect(mocks.createPayment).not.toHaveBeenCalled()
    finish([{ id: 7, name: '库存', type: 'data', enabled: true }])
    await pending
    expect(desk.connected.value).toBe(true)
    expect(mocks.cards).toHaveBeenCalledTimes(1)
  })

  it('自动连接失败显示失败原因、清空卡券，不暂停补货任务或冒充已连接', async () => {
    mocks.cards.mockRejectedValue(new XianyuUnavailableError('闲鱼服务连接失败'))
    const desk = mountDesk()
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.connected.value).toBe(false)
    expect(desk.connectionLabel.value).toBe('连接失败')
    expect(desk.connectionError.value).toContain('闲鱼服务连接失败')
    expect(desk.cards.value).toEqual([])
    expect(desk.notice.value).toBe('')
    expect(desk.localOnly.value).toBe(true)
  })

  it('未配置闲鱼时不发起连接', async () => {
    stored.set(SETTINGS_KEY, JSON.stringify({ ...defaultSettings(), rid: 'Example' }))
    const desk = mountDesk()
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.connectionLabel.value).toBe('未配置')
    expect(desk.connecting.value).toBe(false)
    expect(mocks.cards).not.toHaveBeenCalled()
  })

  it('有地址但无凭据时提示登录，修正后能够重新连接', async () => {
    const settings = JSON.parse(stored.get(SETTINGS_KEY)!)
    settings.accessToken = ''
    stored.set(SETTINGS_KEY, JSON.stringify(settings))
    const desk = mountDesk()
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.connectionError.value).toContain('访问令牌')
    expect(mocks.cards).not.toHaveBeenCalled()
    desk.settings.accessToken = 'updated-jwt'
    await desk.connect()
    expect(desk.connected.value).toBe(true)
    expect(mocks.cards).toHaveBeenCalledTimes(1)
  })

  it('旧地址请求延迟返回时不覆盖用户已修改的地址与连接状态', async () => {
    let finish!: (cards: object[]) => void
    mocks.cards.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const desk = mountDesk()
    await vi.advanceTimersByTimeAsync(0)
    desk.settings.xianyuUrl = 'https://new.example.com'
    finish([{ id: 7, name: '旧库存', type: 'data', enabled: true }])
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.settings.xianyuUrl).toBe('https://new.example.com')
    expect(desk.connected.value).toBe(false)
    expect(desk.cards.value).toEqual([])
  })

  it('闲鱼未填写时仍完成循环，CDK 保存本地且不访问闲鱼', async () => {
    stored.set(SETTINGS_KEY, JSON.stringify({ ...defaultSettings(), rid: 'Example' }))
    const desk = mountDesk()
    await desk.refreshPlans()
    desk.repeatCount.value = 2
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.localOnly.value).toBe(true)
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.batchCompleted.value).toBe(2)
    expect(mocks.cards).not.toHaveBeenCalled()
    expect(mocks.card).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    const persisted = JSON.parse(stored.get(ORDERS_KEY)!)
    expect(persisted).toHaveLength(1)
    expect(persisted[0].bulk.items).toHaveLength(2)
    expect(persisted[0].completedAt).toBeTruthy()
    expect(persisted[0].importedAt).toBeUndefined()
    expect(findCdkOrders(desk.orders.value, 'order-1', 'local')).toHaveLength(2)
  })

  it('连接失败后仍可下单，且不尝试录入', async () => {
    mocks.cards.mockRejectedValue(new XianyuUnavailableError('服务不可用'))
    const desk = await readyDesk()
    expect(desk.connected.value).toBe(false)
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('done')
    expect(desk.active.value?.completedAt).toBeTruthy()
    expect(desk.active.value?.importedAt).toBeUndefined()
    expect(mocks.importCdk).not.toHaveBeenCalled()
  })

  it('未选择卡券时仅保存 CDK，即使已经连接', async () => {
    const desk = await readyDesk()
    desk.target.value = ''
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.snapshot.localOnly).toBe(true)
    expect(desk.active.value?.phase).toBe('done')
    expect(mocks.card).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
  })

  it('下单前闲鱼检测失败时切换本地模式，继续完成所有次数', async () => {
    const desk = await readyDesk()
    mocks.card.mockRejectedValue(new XianyuUnavailableError('连接失败'))
    desk.repeatCount.value = 400
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.batch.value?.snapshot.localOnly).toBe(true)
    expect(mocks.card).toHaveBeenCalledTimes(1)
    expect(mocks.importCdk).not.toHaveBeenCalled()
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
  })

  it('付款后闲鱼不可用时保存 CDK，后续订单不再请求录入', async () => {
    const desk = await readyDesk()
    mocks.importCdk.mockRejectedValue(new XianyuUnavailableError('连接失败'))
    desk.repeatCount.value = 600
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(6000)
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.batchCompleted.value).toBe(600)
    expect(mocks.importCdk).toHaveBeenCalledTimes(1)
    expect(desk.orders.value.every(order => order.completedAt && !order.importedAt)).toBe(true)
    expect(desk.orders.value[2].importIssue).toBe('unavailable')
  })

  it('录入请求发出后断网标记结果未确认，不误报未录入或成功', async () => {
    const desk = await readyDesk()
    mocks.importCdk.mockRejectedValue(new XianyuUnavailableError('连接失败', true))
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.importIssue).toBe('uncertain')
    expect(desk.active.value?.importedAt).toBeUndefined()
    expect(desk.active.value?.completedAt).toBeTruthy()
    expect(findCdkOrders(desk.orders.value, '', 'uncertain')).toHaveLength(1)
  })

  it('刷新后无需闲鱼连接即可查询已保存的 CDK', async () => {
    stored.set(SETTINGS_KEY, JSON.stringify({ ...defaultSettings(), rid: 'Example' }))
    const desk = mountDesk()
    await desk.refreshPlans()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    unmount?.()
    const restored = mountDesk()
    expect(restored.batchCompleted.value).toBe(1)
    expect(restored.batch.value?.status).toBe('done')
    expect(findCdkOrders(restored.orders.value, 'ABCDEFGHIJKLMNOPQRSTUVWX', 'local')).toHaveLength(1)
    expect(findCdkOrders(restored.orders.value, 'Example')).toHaveLength(1)
    expect(findCdkOrders(restored.orders.value, 'order-1')).toHaveLength(1)
    expect(findCdkOrders(restored.orders.value, '不存在')).toHaveLength(0)
    expect(mocks.cards).not.toHaveBeenCalled()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    await restored.resume()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })

  it('本地模式下载失败仍暂停，不标记补货完成', async () => {
    stored.set(SETTINGS_KEY, JSON.stringify({ ...defaultSettings(), rid: 'Example' }))
    mocks.redeem.mockRejectedValue(new Error('下载中断'))
    const desk = mountDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(0)
    expect(desk.active.value?.completedAt).toBeUndefined()
    expect(findCdkOrders(desk.orders.value, '', 'pending')).toHaveLength(1)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })
})

describe('官方批量补货', () => {
  async function startBulk(count = 2) {
    const desk = await readyDesk()
    desk.repeatCount.value = count
    await desk.startOrder()
    return desk
  }

  it.each([1, 2, 200, 201, 1000])('输入 %i 张自动选择流程，只使用配置中的资源 RID', async total => {
    const desk = await readyDesk()
    desk.settings.rid = '  MyResource  '
    desk.repeatCount.value = total
    await desk.startOrder()
    const count = total === 201 ? 199 : Math.min(total, 200)
    expect(mocks.createPayment.mock.calls[0][3]).toBe(count)
    expect(desk.active.value?.snapshot.rid).toBe('MyResource')
    expect(desk.active.value?.bulk?.count).toBe(total > 1 ? count : undefined)
    expect(stored.get(BATCH_KEY)).not.toContain('confirmedRid')
    expect(stored.get(ORDERS_KEY)).not.toContain('confirmedRid')
    desk.settings.rid = 'Other'
    await vi.advanceTimersByTimeAsync(2000)
    if (total === 1) {
      expect(mocks.preflightProject).not.toHaveBeenCalled()
      expect(mocks.checkInBulk).not.toHaveBeenCalled()
      expect(mocks.redeem).toHaveBeenCalledTimes(1)
    } else {
      expect(mocks.preflightProject).toHaveBeenLastCalledWith('MyResource', expect.any(AbortSignal))
      expect(mocks.preflightResource).not.toHaveBeenCalled()
      expect(mocks.checkInBulk.mock.calls[0][0].snapshot.rid).toBe('MyResource')
      expect(mocks.redeem).not.toHaveBeenCalled()
    }
  })

  it('旧任务先继续已有单张订单，其余未下单的部分合并购买', async () => {
    const original = await readyDesk()
    await original.startOrder()
    original.pause()
    unmount!()
    stored.set(BATCH_KEY, JSON.stringify({ ...JSON.parse(stored.get(BATCH_KEY)!), total: 4 }))
    const desk = await readyDesk()
    await desk.resumeBatch()
    expect(mocks.queryPayment).toHaveBeenCalledWith('order-1', expect.any(AbortSignal))
    expect(mocks.createPayment.mock.calls.map(call => call[3])).toEqual([1, 3])
    await vi.advanceTimersByTimeAsync(2000)
    expect(mocks.redeem).toHaveBeenCalledTimes(1)
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    expect(desk.batchCompleted.value).toBe(4)
    expect(desk.batch.value?.status).toBe('done')
  })

  it('兼容旧版已保存的批量订单，恢复后移除重复的 RID', async () => {
    const original = await startBulk()
    original.pause()
    unmount!()
    const orders = JSON.parse(stored.get(ORDERS_KEY)!)
    orders[0].bulk.confirmedRid = 'Example'
    stored.set(ORDERS_KEY, JSON.stringify(orders))
    stored.set(BATCH_KEY, JSON.stringify({ ...JSON.parse(stored.get(BATCH_KEY)!), confirmedRid: 'Example' }))
    const desk = await readyDesk()
    await desk.resumeBatch()
    expect(desk.batch.value?.status).toBe('done')
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(mocks.checkInBulk.mock.calls[0][0].snapshot.rid).toBe('Example')
    expect(stored.get(BATCH_KEY)).not.toContain('confirmedRid')
    expect(stored.get(ORDERS_KEY)).not.toContain('confirmedRid')
  })

  it('付款后等待发全，刷新页面保留部分 CDK，恢复时查原单并且只提交一次分成', async () => {
    mocks.queryPayment.mockResolvedValueOnce(issued(0)).mockResolvedValueOnce(issued(1)).mockResolvedValue(issued(2))
    const desk = await startBulk()
    expect(mocks.preflightProject).toHaveBeenCalledWith('Example', expect.any(AbortSignal))
    expect(mocks.preflightResource).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value).toMatchObject({ phase: 'issuing', payUrl: '', bulk: { count: 2, items: [] } })
    expect(desk.active.value?.paidAt).toBeTruthy()
    await vi.advanceTimersByTimeAsync(2500)
    expect(findCdkOrders(desk.orders.value)).toHaveLength(1)
    expect(mocks.checkInBulk).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    unmount!()
    const restored = await readyDesk()
    expect(restored.batch.value?.status).toBe('paused')
    expect(restored.active.value?.bulk?.items[0].cdk).toBe('key0')
    restored.settings.rid = 'NewRID'
    await restored.resumeBatch()
    expect(mocks.queryPayment).toHaveBeenLastCalledWith('order-1', expect.any(AbortSignal), 2)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    expect(mocks.checkInBulk.mock.calls[0][0].snapshot.rid).toBe('Example')
    expect(mocks.checkInBulk.mock.invocationCallOrder[0]).toBeLessThan(mocks.importCdk.mock.invocationCallOrder[0])
    expect(mocks.trackOrder.mock.calls.map(([e]) => e)).toEqual(['bulk_order_create', 'bulk_pay_success'])
    expect(restored.batchCompleted.value).toBe(2)
    expect(restored.batch.value?.status).toBe('done')
    expect(findCdkOrders(restored.orders.value, '', 'imported')).toHaveLength(2)
  })

  it('分成未确认暂停且限制重试，录入失败恢复时跳过已确认分成', async () => {
    mocks.queryPayment.mockResolvedValue(issued(2))
    mocks.checkInBulk.mockRejectedValueOnce(new Error('分成未确认'))
    mocks.importCdk.mockRejectedValueOnce(new Error('库存变化'))
    const desk = await startBulk()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(mocks.importCdk).not.toHaveBeenCalled()
    await desk.resumeBatch()
    expect(desk.notice.value).toContain('20 秒')
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    await desk.resumeBatch()
    expect(desk.active.value?.bulk?.attributedAt).toBeTruthy()
    expect(desk.active.value?.phase).toBe('error')
    unmount!()
    const restored = await readyDesk()
    await restored.resumeBatch()
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(2)
    expect(mocks.importCdk).toHaveBeenCalledTimes(2)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(restored.active.value?.phase).toBe('done')
  })

  it('超过上限分单且不留单张尾单，断开闲鱼时仅保存本地', async () => {
    mocks.cards.mockResolvedValue([])
    mocks.queryPayment.mockResolvedValueOnce(issued(199)).mockResolvedValueOnce(issued(2, 'tail'))
    const desk = await startBulk(201)
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batchCompleted.value).toBe(199)
    expect(mocks.createPayment.mock.calls.map(call => call[3])).toEqual([199, 2])
    await vi.advanceTimersByTimeAsync(2000)
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(2)
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    expect(findCdkOrders(desk.orders.value, '', 'local')).toHaveLength(201)
    expect(desk.batchCompleted.value).toBe(201)
    expect(desk.batch.value?.status).toBe('done')
  })

  it('复查时跳过已转出码，保留整单记录且不重复分成', async () => {
    const changed = issued(2)
    changed.items[1].transferred = true
    mocks.queryPayment.mockResolvedValueOnce(issued(2)).mockResolvedValue(changed)
    mocks.importCdk.mockRejectedValueOnce(new Error('库存变化'))
    const desk = await startBulk()
    await vi.advanceTimersByTimeAsync(2000)
    await desk.resumeBatch()
    expect(desk.batchSkipped.value).toBe(1)
    expect(mocks.checkInBulk).toHaveBeenCalledTimes(1)
    expect(mocks.importCdk.mock.calls[1][2]).toEqual([0])
    expect(findCdkOrders(desk.orders.value, '', 'unavailable')).toHaveLength(1)
    expect(findCdkOrders(desk.orders.value, '', 'imported')).toHaveLength(1)
  })

  it('同一批次发码不一致时保留已发的记录并暂停', async () => {
    mocks.queryPayment.mockResolvedValueOnce(issued(1)).mockResolvedValue(issued(2, 'other'))
    const desk = await startBulk()
    await vi.advanceTimersByTimeAsync(4500)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.active.value?.bulk?.items[0].cdk).toBe('key0')
    expect(mocks.checkInBulk).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
  })

  it('缺码超时不会自动重下单，继续处理后可完成', async () => {
    mocks.queryPayment.mockResolvedValue(issued(1))
    const desk = await startBulk()
    await vi.advanceTimersByTimeAsync(130000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(mocks.checkInBulk).not.toHaveBeenCalled()
    mocks.queryPayment.mockResolvedValue(issued(2))
    await desk.resume()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(desk.batchCompleted.value).toBe(2)
  })
})
