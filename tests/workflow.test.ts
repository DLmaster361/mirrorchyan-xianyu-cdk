import { createRenderer, defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesk } from '../src/composables/useDesk'
import { BATCH_KEY, defaultSettings, ORDERS_KEY, SETTINGS_KEY } from '../src/lib/storage'
import { MIB } from '../src/types'
import { XianyuUnavailableError } from '../src/lib/xianyu'
import { findCdkOrders } from '../src/lib/cdks'
import { STOCK_LOG_KEY } from '../src/lib/stock-report'

const mocks = vi.hoisted(() => ({
  createPayment: vi.fn(), loadPlan: vi.fn(), loadPlans: vi.fn(), preflightResource: vi.fn(), queryPayment: vi.fn(), redeem: vi.fn(),
  cards: vi.fn(), card: vi.fn(), importCdk: vi.fn(), reorderCard: vi.fn(), login: vi.fn(),
  trackOrder: vi.fn(),
}))
vi.mock('../src/lib/mirror', () => mocks)
vi.mock('../src/lib/telemetry', () => ({ trackOrder: mocks.trackOrder }))
vi.mock('../src/lib/xianyu', async importOriginal => ({ ...(await importOriginal<object>()), XianyuClient: class {
  cards = mocks.cards
  card = mocks.card
  importCdk = mocks.importCdk
  reorderCard = mocks.reorderCard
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
  mocks.createPayment.mockImplementation(async () => ({ custom_order_id: `order-${++orderNumber}`, pay_url: `https://pay.example.com/code-${orderNumber}`, amount: 690, title: '月卡' }))
  mocks.preflightResource.mockResolvedValue(undefined)
  mocks.queryPayment.mockResolvedValue({ cdk: 'abcdefghijklmnopqrstuvwx', expiresAt: '2027-01-07T00:00:00Z' })
  mocks.redeem.mockResolvedValue(2 * MIB)
  mocks.importCdk.mockResolvedValue('inserted')
  mocks.reorderCard.mockImplementation(async (id: number) => ({ id, name: '库存', outcome: 'unchanged', keys: 0, downloadableKeys: 0, quotaKeys: 0, quotaRows: 0, restrictedKeys: 0, removedRows: 0 }))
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
    desk.repeatCount.value = 3
    await desk.startOrder()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    for (let completed = 1; completed <= 3; completed++) {
      await vi.advanceTimersByTimeAsync(2000)
      expect(desk.batchCompleted.value).toBe(completed)
      expect(mocks.createPayment).toHaveBeenCalledTimes(Math.min(completed + 1, 3))
    }
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.orders.value).toHaveLength(3)
    expect(mocks.importCdk).toHaveBeenCalledTimes(3)
    expect(mocks.importCdk.mock.invocationCallOrder[0]).toBeLessThan(mocks.createPayment.mock.invocationCallOrder[1])
    expect(mocks.importCdk.mock.invocationCallOrder[1]).toBeLessThan(mocks.createPayment.mock.invocationCallOrder[2])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.createPayment).toHaveBeenCalledTimes(3)
    expect(JSON.parse(stored.get(BATCH_KEY)!)).toMatchObject({ total: 3, status: 'done' })
  })

  it('循环中的后续订单固定使用开始时的选项', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 2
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
    desk.repeatCount.value = 3
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(4000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(1)
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(6000)
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    await desk.resumeBatch()
    expect(desk.batchCompleted.value).toBe(2)
    expect(desk.active.value?.id).toBe('order-3')
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('done')
    expect(mocks.redeem).toHaveBeenCalledTimes(3)
  })

  it('等待付款时暂停与恢复不会重建已有订单', async () => {
    const desk = await readyDesk()
    desk.repeatCount.value = 2
    await desk.startOrder()
    desk.pause()
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.active.value?.phase).toBe('paused')
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.queryPayment).not.toHaveBeenCalled()
    await desk.resumeBatch()
    expect(desk.batchCompleted.value).toBe(1)
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
  })

  it('入库请求期间暂停，保存该单成功结果但不生成下一单', async () => {
    let finishImport!: (result: string) => void
    mocks.importCdk.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve }))
    const desk = await readyDesk()
    desk.repeatCount.value = 2
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('importing')
    desk.pause()
    finishImport('inserted')
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(1)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    await desk.resumeBatch()
    expect(desk.active.value?.id).toBe('order-2')
    expect(mocks.importCdk).toHaveBeenCalledTimes(1)
  })

  it('下单请求期间暂停仍保存已返回订单，恢复时先查询它', async () => {
    let finishCreate!: (value: object) => void
    mocks.createPayment.mockImplementationOnce(() => new Promise(resolve => { finishCreate = resolve }))
    const desk = await readyDesk()
    desk.repeatCount.value = 2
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
    mocks.preflightResource.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('资源不可用')).mockResolvedValue(undefined)
    const desk = await readyDesk()
    desk.repeatCount.value = 2
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batchCompleted.value).toBe(1)
    expect(desk.batch.value?.status).toBe('paused')
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    await desk.resumeBatch()
    expect(mocks.createPayment).toHaveBeenCalledTimes(2)
    expect(desk.active.value?.phase).toBe('waiting')
  })

  it('刷新后保留次数与进度，手动恢复后完成剩余订单', async () => {
    const original = await readyDesk()
    original.repeatCount.value = 3
    await original.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    unmount?.()
    const restored = await readyDesk()
    expect(restored.batch.value?.status).toBe('paused')
    expect(restored.batchCompleted.value).toBe(1)
    expect(restored.repeatCount.value).toBe(3)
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
    desk.repeatCount.value = 3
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
    desk.repeatCount.value = 2
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    desk.selectOrder(desk.orders.value[1])
    expect(desk.active.value?.id).toBe('order-2')
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batchCompleted.value).toBe(2)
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

describe('定时重排现有卡券', () => {
  const interval = 10 * 60 * 1000

  it('记录十分钟执行时间、下轮时间、每张卡券的限额统计，并在刷新后恢复', async () => {
    mocks.reorderCard.mockResolvedValueOnce({ id: 7, name: '库存', outcome: 'updated', keys: 3, downloadableKeys: 2, quotaKeys: 1, quotaRows: 5, restrictedKeys: 0, removedRows: 0 })
    const desk = await readyDesk()
    expect(desk.stockNextAt.value).toBe(Date.now() + interval)
    await vi.advanceTimersByTimeAsync(interval)
    const run = desk.stockRuns.value[0]
    expect(run.status).toBe('success')
    expect(run.source).toBe('auto')
    expect(run.finishedAt).toBeTruthy()
    expect(run.cards[0]).toMatchObject({ quotaKeys: 1, quotaRows: 5 })
    expect(run.message).toContain('1 张含今日次数耗尽')
    expect(desk.stockNextAt.value).toBe(Date.now() + interval)
    expect(JSON.parse(stored.get(STOCK_LOG_KEY)!)[0].id).toBe(run.id)
    unmount?.()
    const restored = mountDesk()
    expect(restored.stockRuns.value[0]).toEqual(run)
  })

  it('手动立即整理同样记录来源并重新计算十分钟周期', async () => {
    const desk = await readyDesk()
    await vi.advanceTimersByTimeAsync(1000)
    await desk.sortStockNow()
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
    expect(desk.stockRuns.value[0].source).toBe('manual')
    expect(desk.stockRuns.value[0].message).toContain('0 张含今日次数耗尽')
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(2)
  })

  it('补货与锁占用时留下明确跳过记录，而不是冒充完成', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(interval)
    expect(desk.stockRuns.value[0]).toMatchObject({ status: 'skipped', message: '补货任务运行中', cards: [] })
    desk.stopBatch()
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _opts: unknown, callback: (lock: null) => Promise<void>) => callback(null) } })
    await desk.sortStockNow()
    expect(desk.stockRuns.value[0]).toMatchObject({ status: 'skipped', message: '另一个标签页正在操作库存', cards: [] })
  })

  it('运行时显示逐卡券进度，失败不计作已完成并保留错误', async () => {
    mocks.reorderCard.mockImplementationOnce(async (_id, _resource, _signal, onProgress) => {
      onProgress(2)
      throw new Error('状态查询失败')
    })
    const desk = await readyDesk()
    await desk.sortStockNow()
    expect(desk.stockRuns.value[0].status).toBe('error')
    expect(desk.stockRuns.value[0].message).toContain('已查 2 个 CDK')
    expect(desk.stockRuns.value[0].message).toContain('状态查询失败')
    expect(desk.stockRuns.value[0].cards).toEqual([])
  })

  it('其他页同步整理记录不会触发订单存储冲突', async () => {
    const desk = await readyDesk()
    const handler = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'storage')![1] as unknown as (event: { key: string }) => void
    await desk.sortStockNow()
    handler({ key: STOCK_LOG_KEY })
    expect(desk.storageError.value).toBe('')
    expect(desk.stockRuns.value).toHaveLength(1)
  })

  it('已连接时每十分钟处理绑定目标，同一 ID 只处理一次且不新增 CDK', async () => {
    const desk = await readyDesk()
    desk.settings.targets = { 'monthly:temporary': '7', 'monthly:exclusive': '7', 'quarterly:temporary': '8', 'annual:temporary': '' }
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.reorderCard.mock.calls.map(([id]) => id)).toEqual([7, 8])
    expect(mocks.reorderCard.mock.calls[0][1]).toEqual({ rid: 'Example', os: '', arch: '', channel: 'stable' })
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard.mock.calls.map(([id]) => id)).toEqual([7, 8, 7, 8])
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(desk.orders.value).toEqual([])
  })

  it('未连接、连接失败或未绑定卡券时不排序', async () => {
    mocks.cards.mockRejectedValueOnce(new XianyuUnavailableError('连接失败'))
    const desk = mountDesk()
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
    await desk.connect()
    desk.settings.targets = {}
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
    desk.settings.targets = { 'monthly:temporary': '7' }
    desk.disconnect()
    await vi.advanceTimersByTimeAsync(interval * 2)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
  })

  it('补货运行中跳过定时重排，结束后下一周期恢复', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
    desk.stopBatch()
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
  })

  it('其他标签页持有操作锁时跳过，不排队写库存', async () => {
    await readyDesk()
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: { ifAvailable: boolean }, callback: (lock: null) => Promise<void>) => {
      expect(options.ifAvailable).toBe(true)
      return callback(null)
    } } })
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
  })
  it('资源配置无效时跳过，修正后下个周期正常整理', async () => {
    const desk = await readyDesk()
    desk.settings.rid = ''
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).not.toHaveBeenCalled()
    desk.settings.rid = 'UpdatedResource'
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
    expect(mocks.reorderCard.mock.calls[0][1].rid).toBe('UpdatedResource')
  })

  it('查询失败显示错误，下个周期重试，不改变订单或连接状态', async () => {
    mocks.reorderCard.mockRejectedValueOnce(new Error('下载状态查询失败'))
    const desk = await readyDesk()
    await vi.advanceTimersByTimeAsync(interval)
    expect(desk.notice.value).toContain('自动排序未完成')
    expect(desk.connected.value).toBe(true)
    expect(desk.busy.value).toBe(false)
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(2)
    expect(desk.batch.value).toBeNull()
  })

  it('闲鱼服务失效时更新连接状态并停止下一轮，重连后恢复', async () => {
    mocks.reorderCard.mockRejectedValueOnce(new XianyuUnavailableError('登录已失效'))
    const desk = await readyDesk()
    await vi.advanceTimersByTimeAsync(interval * 2)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
    expect(desk.connected.value).toBe(false)
    expect(desk.connectionError.value).toContain('登录已失效')
    await desk.connect()
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(2)
  })

  it('重排未结束时不重入且阻止下单，结束后再等十分钟', async () => {
    let finish!: () => void
    mocks.reorderCard.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const desk = await readyDesk()
    await vi.advanceTimersByTimeAsync(interval * 3)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
    expect(desk.workflowLocked.value).toBe(true)
    await desk.startOrder()
    expect(mocks.createPayment).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(desk.busy.value).toBe(false)
    await vi.advanceTimersByTimeAsync(interval)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(2)
  })

  it('页面卸载中止请求并清除定时器，不再处理后续卡券', async () => {
    let pendingSignal!: AbortSignal
    mocks.reorderCard.mockImplementationOnce((_id, _resource, signal: AbortSignal) => new Promise((_resolve, reject) => {
      pendingSignal = signal
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const desk = await readyDesk()
    desk.settings.targets['annual:temporary'] = '8'
    await vi.advanceTimersByTimeAsync(interval)
    unmount?.()
    await vi.advanceTimersByTimeAsync(interval * 2)
    expect(pendingSignal.aborted).toBe(true)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
  })

  it('修改系统地址中止旧系统上的重排并停止定时器', async () => {
    let pendingSignal!: AbortSignal
    mocks.reorderCard.mockImplementationOnce((_id, _resource, signal: AbortSignal) => new Promise((_resolve, reject) => {
      pendingSignal = signal
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const desk = await readyDesk()
    await vi.advanceTimersByTimeAsync(interval)
    desk.settings.xianyuUrl = 'https://new.example.com'
    await vi.advanceTimersByTimeAsync(interval * 2)
    expect(pendingSignal.aborted).toBe(true)
    expect(desk.connected.value).toBe(false)
    expect(mocks.reorderCard).toHaveBeenCalledTimes(1)
  })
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
    expect(mocks.redeem).toHaveBeenCalledTimes(2)
    const persisted = JSON.parse(stored.get(ORDERS_KEY)!)
    expect(persisted).toHaveLength(2)
    expect(persisted.every((order: { completedAt?: string; importedAt?: string; cdk?: string }) => order.completedAt && order.cdk && !order.importedAt)).toBe(true)
    expect(findCdkOrders(desk.orders.value, 'order-1', 'local')).toHaveLength(1)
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
    desk.repeatCount.value = 2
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
    desk.repeatCount.value = 3
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(6000)
    expect(desk.batch.value?.status).toBe('done')
    expect(desk.batchCompleted.value).toBe(3)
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
    desk.repeatCount.value = 2
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.batch.value?.status).toBe('paused')
    expect(desk.batchCompleted.value).toBe(0)
    expect(desk.active.value?.completedAt).toBeUndefined()
    expect(findCdkOrders(desk.orders.value, '', 'pending')).toHaveLength(1)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })
})
